function is_plain_object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function matches_type(value: unknown, expected: string): boolean {
  switch (expected) {
    case "null":
      return value === null;
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return is_plain_object(value);
    default:
      return true;
  }
}

function deep_equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => deep_equal(item, b[idx]));
  }
  if (is_plain_object(a) && is_plain_object(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    return keysA.length === keysB.length && keysA.every((key) => Object.hasOwn(b, key) && deep_equal(a[key], b[key]));
  }
  return false;
}

/**
 * Validate a JSON value against a JSON Schema subset used by structured_output.
 * Returns an array of human-readable violation strings (empty when valid).
 */
export function validate_json_schema(schema: Record<string, unknown>, value: unknown, path = "$"): string[] {
  const violations: string[] = [];

  if (Object.hasOwn(schema, "const") && !deep_equal(value, schema.const)) {
    violations.push(`${path}: must equal constant ${JSON.stringify(schema.const)}`);
    return violations;
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => deep_equal(value, entry))) {
    violations.push(`${path}: must be one of ${JSON.stringify(schema.enum)}`);
    return violations;
  }

  if (typeof schema.type === "string") {
    if (!matches_type(value, schema.type)) {
      violations.push(`${path}: expected type ${schema.type}`);
      return violations;
    }
  } else if (Array.isArray(schema.type)) {
    const allowed = schema.type.filter((item): item is string => typeof item === "string");
    if (allowed.length > 0 && !allowed.some((item) => matches_type(value, item))) {
      violations.push(`${path}: expected one of types ${allowed.join(", ")}`);
      return violations;
    }
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      violations.push(`${path}: length must be >= ${schema.minLength}`);
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      violations.push(`${path}: length must be <= ${schema.maxLength}`);
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      violations.push(`${path}: must be >= ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      violations.push(`${path}: must be <= ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      violations.push(`${path}: must contain at least ${schema.minItems} items`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      violations.push(`${path}: must contain at most ${schema.maxItems} items`);
    }
    if (is_plain_object(schema.items)) {
      for (let i = 0; i < value.length; i += 1) {
        violations.push(...validate_json_schema(schema.items, value[i], `${path}[${i}]`));
      }
    }
  }

  if (is_plain_object(value)) {
    const props = is_plain_object(schema.properties) ? schema.properties : undefined;
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === "string" && !Object.hasOwn(value, key)) {
          violations.push(`${path}.${key}: required property is missing`);
        }
      }
    }
    if (props) {
      for (const [key, propSchema] of Object.entries(props)) {
        if (Object.hasOwn(value, key) && is_plain_object(propSchema)) {
          violations.push(...validate_json_schema(propSchema, value[key], `${path}.${key}`));
        }
      }
    }
    if (schema.additionalProperties === false) {
      const allowedKeys = new Set(props ? Object.keys(props) : []);
      for (const key of Object.keys(value)) {
        if (!allowedKeys.has(key)) {
          violations.push(`${path}.${key}: additional property is not allowed`);
        }
      }
    } else if (is_plain_object(schema.additionalProperties)) {
      const allowedKeys = new Set(props ? Object.keys(props) : []);
      for (const key of Object.keys(value)) {
        if (!allowedKeys.has(key)) {
          violations.push(...validate_json_schema(schema.additionalProperties, value[key], `${path}.${key}`));
        }
      }
    }
  }

  if (Array.isArray(schema.anyOf)) {
    const branches = schema.anyOf.filter(is_plain_object);
    if (branches.length > 0 && !branches.some((branch) => validate_json_schema(branch, value, path).length === 0)) {
      violations.push(`${path}: does not match any allowed anyOf schema`);
    }
  }

  if (Array.isArray(schema.oneOf)) {
    const branches = schema.oneOf.filter(is_plain_object);
    if (branches.length > 0) {
      const matchCount = branches.filter((branch) => validate_json_schema(branch, value, path).length === 0).length;
      if (matchCount !== 1) {
        violations.push(`${path}: must match exactly one oneOf schema (matched ${matchCount})`);
      }
    }
  }

  return violations;
}
