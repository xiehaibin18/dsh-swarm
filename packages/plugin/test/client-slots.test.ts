import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

type Translate = (key: string, params?: Record<string, unknown>) => string;
type LocaleDictionary = Record<string, Record<string, string>>;

interface MockReactElement {
  type: unknown;
  props: Record<string, unknown>;
  children: unknown[];
}

interface MockReact {
  createElement: (
    type: unknown,
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ) => MockReactElement;
  Fragment: symbol;
  useState: (initial: unknown) => [unknown, () => void];
  useEffect: () => void;
  useRef: (initial: unknown) => { current: unknown };
  useCallback: (callback: unknown) => unknown;
  useMemo: (factory: unknown) => unknown;
  memo: (component: unknown) => unknown;
}

interface MockLocale {
  readonly dictionaries: Map<string, LocaleDictionary>;
  set_language: (language: string) => void;
  register: (namespace: string, dictionary: LocaleDictionary) => () => void;
  bind: (namespace: string) => Translate;
}

interface SlotRegistration {
  meta: Record<string, unknown>;
  component: unknown;
}

interface PluginContext {
  effect: (callback: () => (() => void) | void) => void;
  locale: MockLocale;
  slots: {
    inject: (slot_name: string, callback: () => unknown) => unknown;
    register: (meta: Record<string, unknown>, component: unknown) => () => void;
  };
}

interface ClientPlugin {
  inject: readonly string[];
  apply: (ctx: PluginContext) => void | Promise<void>;
}

interface ClientModuleDefinition {
  id: string;
  factory: (require: (module_id: string) => unknown) => ClientPlugin;
}

interface LoadedClientBundle {
  id: string;
  plugin: ClientPlugin;
  required_modules: string[];
}

interface AppliedClient {
  locale: MockLocale;
  registrations: SlotRegistration[];
}

function create_mock_react(): MockReact {
  return {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children };
    },
    Fragment: Symbol("Fragment"),
    useState(initial) {
      const value = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [value, () => {}];
    },
    useEffect() {},
    useRef(initial) {
      return { current: initial };
    },
    useCallback(callback) {
      return callback;
    },
    useMemo(factory) {
      return typeof factory === "function" ? (factory as () => unknown)() : factory;
    },
    memo(component) {
      return component;
    },
  };
}

function load_client_bundle(): LoadedClientBundle {
  const source = readFileSync(new URL("../src/client/client.js", import.meta.url), "utf8");
  const mock_react = create_mock_react();
  const loaded_definitions: Array<ClientModuleDefinition | undefined> = [];

  const mock_window = {
    __ModuleLoader__: {
      load(definition: ClientModuleDefinition): void {
        loaded_definitions.push(definition);
      },
    },
  };

  const run_module = new Function("window", source);
  run_module(mock_window);

  const definition = loaded_definitions[0];
  if (definition === undefined) {
    throw new Error("client module did not register itself with __ModuleLoader__");
  }

  const required_modules: string[] = [];
  const mock_require = (module_id: string): unknown => {
    required_modules.push(module_id);
    if (module_id === "react") return mock_react;
    throw new Error(`unexpected client module require: ${module_id}`);
  };

  return { id: definition.id, plugin: definition.factory(mock_require), required_modules };
}

function create_mock_locale(): MockLocale {
  const dictionaries = new Map<string, LocaleDictionary>();
  let active_language = "zh";

  return {
    dictionaries,
    set_language(language) {
      active_language = language;
    },
    register(namespace, dictionary) {
      dictionaries.set(namespace, dictionary);
      return () => {};
    },
    bind(namespace) {
      return (key, params) => {
        const template = dictionaries.get(namespace)?.[active_language]?.[key] ?? key;
        if (params === undefined) return template;
        return template.replace(/\{(\w+)\}/g, (match, name) =>
          name in params ? String(params[name]) : match,
        );
      };
    },
  };
}

async function apply_client(): Promise<AppliedClient> {
  const { plugin } = load_client_bundle();
  const locale = create_mock_locale();
  const registrations: SlotRegistration[] = [];

  const ctx: PluginContext = {
    effect(callback) {
      callback();
    },
    locale,
    slots: {
      inject(_slot_name, callback) {
        return callback();
      },
      register(meta, component) {
        registrations.push({ meta, component });
        return () => {};
      },
    },
  };

  await plugin.apply(ctx);
  return { locale, registrations };
}

function find_registration(
  registrations: readonly SlotRegistration[],
  slot_name: string,
): SlotRegistration {
  const registration = registrations.find((candidate) => candidate.meta.name === slot_name);
  if (registration === undefined) {
    throw new Error(`missing slot registration: ${slot_name}`);
  }
  return registration;
}

function call_slot_label(label: unknown, translate: Translate): string | undefined {
  if (typeof label === "string") return label;
  if (typeof label !== "function") return undefined;

  const invoke_label = label as (...args: unknown[]) => unknown;
  const attempts: unknown[][] = [[], [translate]];
  for (const args of attempts) {
    try {
      const value = invoke_label(...args);
      if (typeof value === "string") return value;
    } catch {
      // Try the next supported label calling convention.
    }
  }
  return undefined;
}

describe("dsh-swarm client slot contract", () => {
  test("registers the dsh-swarm-plugin module with slots and locale injection", () => {
    const bundle = load_client_bundle();

    expect(bundle.id).toBe("dsh-swarm-plugin");
    expect(bundle.required_modules).toContain("react");
    expect(bundle.plugin.inject).toContain("slots");
    expect(bundle.plugin.inject).toContain("locale");
    expect(typeof bundle.plugin.apply).toBe("function");
  });

  test("registers the dshSwarm locale dictionary for zh and en", async () => {
    const applied = await apply_client();
    const dictionary = applied.locale.dictionaries.get("dshSwarm");

    expect(dictionary).toBeDefined();
    for (const language of ["zh", "en"]) {
      const entry = dictionary?.[language];
      expect(entry).toBeDefined();
      expect(entry?.panelLabel?.length ?? 0).toBeGreaterThan(0);
      expect(entry?.openObservatory?.length ?? 0).toBeGreaterThan(0);
      for (const key of ["openSession", "clearHistory", "ephemeralDisposedHint", "persistedTag"] as const) {
        expect(entry?.[key]?.length ?? 0).toBeGreaterThan(0);
      }
    }
    expect(dictionary?.zh?.panelLabel).not.toBe(dictionary?.en?.panelLabel);
    expect(dictionary?.zh?.openObservatory).not.toBe(dictionary?.en?.openObservatory);
  });

  test("registers the main slot with the dshSwarm locale", async () => {
    const applied = await apply_client();
    const main = find_registration(applied.registrations, "main");

    expect(main.meta.key).toBe("dsh-swarm");
    expect(main.meta.locale).toBe("dshSwarm");
    expect(typeof main.component).toBe("function");
  });

  test("registers the sidebar panel list and trailing entries", async () => {
    const applied = await apply_client();

    const panel = find_registration(applied.registrations, "sidebar.panellist");
    expect(panel.meta.id).toBe("dsh-swarm");
    expect(panel.meta.order).toBe(20);
    expect(panel.meta.locale).toBe("dshSwarm");
    expect(typeof panel.component).toBe("function");

    const trailing = find_registration(applied.registrations, "sidebar.panellist.trailing");
    expect(trailing.meta.id).toBe("dsh-swarm");
    expect(typeof trailing.component).toBe("function");
  });

  test("localizes the sidebar panel label for zh and en", async () => {
    const applied = await apply_client();
    const dictionary = applied.locale.dictionaries.get("dshSwarm");
    const panel = find_registration(applied.registrations, "sidebar.panellist");

    expect(dictionary).toBeDefined();

    for (const language of ["zh", "en"] as const) {
      applied.locale.set_language(language);
      const translate = applied.locale.bind("dshSwarm");
      const label = call_slot_label(panel.meta.label, translate);
      expect(label).toBe(dictionary?.[language]?.panelLabel);
    }
  });

  test("renders the sidebar panel icon as a direct svg element", async () => {
    const applied = await apply_client();
    const panel = find_registration(applied.registrations, "sidebar.panellist");
    expect(typeof panel.component).toBe("function");

    const render_icon = panel.component as (props: Record<string, unknown>) => MockReactElement;
    const element = render_icon({ size: 18, active: true });

    expect(element.type).toBe("svg");
    expect(element.props.width).toBe(18);
    expect(element.props.height).toBe(18);
    expect(element.props["aria-hidden"]).toBe("true");
  });

  test("registers the plugins.bundle.config settings slot", async () => {
    const applied = await apply_client();
    const config = find_registration(applied.registrations, "plugins.bundle.config");

    expect(config.meta.key).toBe("dsh-swarm-plugin");
    expect(typeof config.component).toBe("function");
  });
});
