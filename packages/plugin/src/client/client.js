window.__ModuleLoader__.load({
  id: 'dsh-swarm-plugin',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const ADMIN_STATUS = '/api/dsh-swarm/admin/status';
    const ADMIN_LANES = '/api/dsh-swarm/admin/lanes';
    const ADMIN_CANCEL = '/api/dsh-swarm/admin/cancel';
    const ADMIN_DISPOSE = '/api/dsh-swarm/admin/dispose';
    const ADMIN_CLEAR_HISTORY = '/api/dsh-swarm/admin/clear-history';

    const LANES = ['llm', 'io-light', 'search', 'exec-heavy'];
    const LANE_LABEL_KEYS = {
      llm: 'laneLlm',
      'io-light': 'laneIoLight',
      search: 'laneSearch',
      'exec-heavy': 'laneExecHeavy',
    };
    /** Fallback used when the plugin cannot resolve the sibling MCP entry at runtime. */
    const MCP_ENTRY_PLACEHOLDER = '<path-to-dsh-swarm>/packages/mcp/src/index.ts';
    const POLL_ACTIVE_MS = 2500;
    const POLL_IDLE_MS = 8000;
    /** The left-sidebar global panel id shared by the main panel, its icon, and its badge. */
    const PANEL_ID = 'dsh-swarm';
    /** Background badge poll cadence: fast while runs are active, slow while idle. */
    const BG_POLL_ACTIVE_MS = 4000;
    const BG_POLL_IDLE_MS = 10000;

    const DICT = {
      zh: {
        title: 'Swarm 智能体集群',
        panelLabel: 'Swarm 看板',
        openObservatory: '打开 Swarm 独立看板',
        settingsHint: 'Swarm 监控面板已作为独立入口接入左侧导航栏，可在左侧栏直接固定或从「更多」菜单打开。',
        activeCountAria: '{count} 个活跃任务',
        subtitle: '实时观测并调控当前宿主中的智能体集群：车道限流、批次进度、独立任务与应急操作。',
        loading: '正在读取集群状态…',
        refresh: '刷新',
        refreshing: '刷新中…',
        retry: '重试',
        autoRefresh: '自动刷新',
        autoRefreshInterval: '每 {seconds} 秒',
        statusListening: '监听中',
        statusStopped: '未监听',
        statSocket: 'Unix Socket 路径',
        statPid: '宿主 PID',
        statRss: '内存 RSS',
        statActive: '活跃任务',
        statTokens: '累计 Token',
        statTracked: '跟踪对象',
        tokensBreakdown: '输入 {input} · 输出 {output}',
        trackedValue: '{runs} 任务 / {batches} 批次',

        lanesTitle: '资源车道限流',
        lanesHint: '为四类工具调用设置并发上限（1～64）。占用条表示当前并发与上限之比，排队数表示正在等待车道的任务数。',
        laneLlm: 'LLM 调用',
        laneIoLight: '轻量 I/O',
        laneSearch: '搜索',
        laneExecHeavy: '重负载执行',
        laneLimitLabel: '上限',
        laneLimitAria: '{lane} 并发上限',
        laneOccupied: '{active} / {limit}',
        laneQueued: '排队 {count}',
        laneNoQueue: '无排队',
        saveLimits: '保存上限',
        lanesSaved: '车道上限已更新',
        laneInvalid: '车道上限必须是 1～64 的整数。',

        emergencyTitle: '应急控制',
        emergencyHint: '遇到失控或需要立即止损时使用：取消会中止全部活跃与排队任务；释放会回收已结束任务的内存 Agent 句柄（可复盘会话仍保留供查看）。',
        cancelAll: '取消全部活跃任务',
        disposeAll: '释放全部任务',
        confirmCancelAll: '确定取消全部活跃任务（含排队中）？该操作不可撤销。',
        confirmDisposeAll: '确定释放全部任务的内存句柄？释放后将不能再向其追问，但可复盘会话仍可跳转查看。',

        liveTitle: '实时批次与独立任务',
        liveHint: '批次可折叠展示；单个任务与整个批次都支持一键取消或释放。',
        liveSummary: '{batches} 个批次 · {standalone} 个独立任务',
        noRuns: '当前没有跟踪中的批次或任务。',
        standaloneTitle: '独立任务',
        batchFallbackLabel: '批次 {id}',
        batchConcurrency: '并发 {count}',
        batchProgress: '{settled}/{total} 已结束',
        batchDone: '已完成',
        batchInProgress: '进行中',
        collapseBatch: '折叠批次',
        expandBatch: '展开批次',
        cancelBatch: '取消批次',
        disposeBatch: '释放批次',
        confirmCancelBatch: '确定取消批次「{label}」中所有未结束的任务？',
        confirmDisposeBatch: '确定释放批次「{label}」的全部任务句柄？',
        cancel: '取消',
        dispose: '释放',
        confirmCancelRun: '确定取消任务「{label}」？',
        confirmDisposeRun: '确定释放任务「{label}」的句柄？',
        statusQueued: '排队中',
        statusRunning: '运行中',
        statusCompleted: '已完成',
        statusFailed: '失败',
        statusCancelled: '已取消',
        disposedTag: '已释放',
        ephemeralTag: '纯内存',
        persistedTag: '可复盘',
        openSession: '查看会话',
        ephemeralDisposedHint: '纯内存会话已释放，无法跳转查看',
        profileNone: '无工具',
        profileReadonly: '只读',
        profileWorkspace: '工作区可写',
        runtimeNone: '无工具',
        runtimeDirect: '直调',
        runtimeBun: 'Bun PTC',
        runtimePsychoscript: 'Psychoscript',
        runtimeJillclimb: 'jillclimb',
        stepsValue: '{count} 步',
        lastToolLabel: '最近工具',
        noTool: '尚未调用工具',
        durationLabel: '耗时',
        tokensLabel: 'Token',
        errorLabel: '错误',
        countQueued: '排队 {count}',
        countRunning: '运行 {count}',
        countCompleted: '完成 {count}',
        countFailed: '失败 {count}',
        countCancelled: '取消 {count}',

        mcpTitle: 'MCP 快速接入',
        mcpHint: '把下面的 JSON 粘贴进 Antigravity 等 MCP 客户端的 mcpServers 配置，即可通过本机 Unix Socket 连上当前宿主。',
        copyMcpJson: '复制 MCP JSON',
        copied: '已复制',
        copyFailed: '复制失败：',

        cancelledCount: '已取消 {count} 个任务',
        disposedCount: '已释放 {count} 个任务',
        clearHistory: '清空已释放历史',
        confirmClearHistory: '确定从看板移除全部已释放的历史记录？（已落盘的会话文件不会被删除）',
        clearedHistoryCount: '已清空 {count} 条历史记录',
        nothingAffected: '没有需要处理的任务。',
        statusRequestFailed: '状态请求失败',
        errorPrefix: '操作失败：',
        unknownError: '未知错误',
      },
      en: {
        title: 'Swarm Observatory',
        panelLabel: 'Swarm',
        openObservatory: 'Open Swarm Observatory',
        settingsHint: 'Swarm Observatory is available as a dedicated global panel in the left sidebar (pin or unpin it anytime from the More menu).',
        activeCountAria: '{count} active runs',
        subtitle: 'Observe and steer the live agent swarm in this host: lane throttling, batch progress, standalone runs, and emergency controls.',
        loading: 'Loading swarm status…',
        refresh: 'Refresh',
        refreshing: 'Refreshing…',
        retry: 'Retry',
        autoRefresh: 'Auto-refresh',
        autoRefreshInterval: 'every {seconds}s',
        statusListening: 'Listening',
        statusStopped: 'Stopped',
        statSocket: 'Unix socket path',
        statPid: 'Host PID',
        statRss: 'Memory RSS',
        statActive: 'Active runs',
        statTokens: 'Total tokens',
        statTracked: 'Tracked',
        tokensBreakdown: 'input {input} · output {output}',
        trackedValue: '{runs} runs / {batches} batches',

        lanesTitle: 'Resource lane throttling',
        lanesHint: 'Cap concurrency per tool class (1–64). The bar shows current concurrency against the limit; the pill shows how many runs are waiting for the lane.',
        laneLlm: 'LLM calls',
        laneIoLight: 'Light I/O',
        laneSearch: 'Search',
        laneExecHeavy: 'Heavy execution',
        laneLimitLabel: 'Limit',
        laneLimitAria: '{lane} concurrency limit',
        laneOccupied: '{active} / {limit}',
        laneQueued: 'queued {count}',
        laneNoQueue: 'no queue',
        saveLimits: 'Save limits',
        lanesSaved: 'Lane limits updated',
        laneInvalid: 'Lane limits must be whole numbers between 1 and 64.',

        emergencyTitle: 'Emergency controls',
        emergencyHint: 'Use when the swarm runs away or needs an immediate stop: Cancel aborts active/queued runs; Dispose reclaims live in-memory agent handles (saved sessions remain viewable).',
        cancelAll: 'Cancel all active',
        disposeAll: 'Dispose all',
        confirmCancelAll: 'Cancel every active and queued run? This cannot be undone.',
        confirmDisposeAll: 'Dispose all live agent handles? Follow-up turns will be disabled, while saved sessions remain viewable.',

        liveTitle: 'Live batches & standalone runs',
        liveHint: 'Batches collapse for a compact view; cancel or dispose a single run or a whole batch in one click.',
        liveSummary: '{batches} batches · {standalone} standalone runs',
        noRuns: 'No batches or runs are being tracked.',
        standaloneTitle: 'Standalone runs',
        batchFallbackLabel: 'Batch {id}',
        batchConcurrency: 'concurrency {count}',
        batchProgress: '{settled}/{total} settled',
        batchDone: 'Done',
        batchInProgress: 'In progress',
        collapseBatch: 'Collapse batch',
        expandBatch: 'Expand batch',
        cancelBatch: 'Cancel batch',
        disposeBatch: 'Dispose batch',
        confirmCancelBatch: 'Cancel every unfinished run in batch "{label}"?',
        confirmDisposeBatch: 'Dispose all run handles in batch "{label}"?',
        cancel: 'Cancel',
        dispose: 'Dispose',
        confirmCancelRun: 'Cancel run "{label}"?',
        confirmDisposeRun: 'Dispose the handle of run "{label}"?',
        statusQueued: 'Queued',
        statusRunning: 'Running',
        statusCompleted: 'Completed',
        statusFailed: 'Failed',
        statusCancelled: 'Cancelled',
        disposedTag: 'Disposed',
        ephemeralTag: 'In-memory',
        persistedTag: 'Saved',
        openSession: 'Open session',
        ephemeralDisposedHint: 'In-memory session was disposed and cannot be opened',
        profileNone: 'No tools',
        profileReadonly: 'Read-only',
        profileWorkspace: 'Workspace write',
        runtimeNone: 'No tools',
        runtimeDirect: 'Direct',
        runtimeBun: 'Bun PTC',
        runtimePsychoscript: 'Psychoscript',
        runtimeJillclimb: 'jillclimb',
        stepsValue: '{count} steps',
        lastToolLabel: 'Last tool',
        noTool: 'No tool call yet',
        durationLabel: 'Duration',
        tokensLabel: 'Tokens',
        errorLabel: 'Error',
        countQueued: 'queued {count}',
        countRunning: 'running {count}',
        countCompleted: 'done {count}',
        countFailed: 'failed {count}',
        countCancelled: 'cancelled {count}',

        mcpTitle: 'Quick MCP setup',
        mcpHint: 'Paste this JSON into the mcpServers config of an MCP client such as Antigravity to reach this host over its local Unix socket.',
        copyMcpJson: 'Copy MCP JSON',
        copied: 'Copied',
        copyFailed: 'Copy failed: ',

        cancelledCount: 'Cancelled {count} run(s)',
        disposedCount: 'Disposed {count} run(s)',
        clearHistory: 'Clear disposed history',
        confirmClearHistory: 'Remove all disposed runs from this view? Saved session logs on disk will not be deleted.',
        clearedHistoryCount: 'Cleared {count} history record(s)',
        nothingAffected: 'Nothing needed attention.',
        statusRequestFailed: 'Status request failed.',
        errorPrefix: 'Action failed: ',
        unknownError: 'Unknown error',
      },
    };

    async function apiFetch(url, options) {
      const res = await fetch(url, {
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        ...options,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || data.error || `HTTP ${res.status}`);
      }
      return data;
    }

    function errorMessage(err) {
      if (err instanceof Error && err.message) return err.message;
      if (typeof err === 'string' && err) return err;
      return String(err || '');
    }

    function formatNumber(value) {
      return Number.isFinite(value) ? value.toLocaleString() : '0';
    }

    function formatBytes(bytes) {
      if (!Number.isFinite(bytes)) return '—';
      if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    function formatDuration(ms) {
      if (!Number.isFinite(ms) || ms < 0) return '—';
      if (ms < 1000) return `${Math.round(ms)} ms`;
      const seconds = ms / 1000;
      if (seconds < 60) return `${seconds.toFixed(1)} s`;
      return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
    }

    function summarize(text, max) {
      const flat = String(text || '').replace(/\s+/g, ' ').trim();
      const cap = max || 160;
      return flat.length > cap ? `${flat.slice(0, cap)}…` : flat;
    }

    function runDurationMs(run) {
      if (!run || !Number.isFinite(run.startedAt)) return null;
      const end = Number.isFinite(run.finishedAt) ? run.finishedAt : Date.now();
      return Math.max(0, end - run.startedAt);
    }

    function runTokens(run) {
      const usage = run && run.usage;
      if (!usage) return null;
      if (Number.isFinite(usage.totalTokens)) return usage.totalTokens;
      const input = Number.isFinite(usage.inputTokens) ? usage.inputTokens : 0;
      const output = Number.isFinite(usage.outputTokens) ? usage.outputTokens : 0;
      return input + output > 0 ? input + output : null;
    }

    function buildMcpJson(socketPath, mcpEntryPath) {
      return JSON.stringify(
        {
          mcpServers: {
            dsh_swarm: {
              command: 'bun',
              args: [mcpEntryPath || MCP_ENTRY_PLACEHOLDER],
              ...(socketPath ? { env: { DSH_SWARM_SOCKET: socketPath } } : {}),
            },
          },
        },
        null,
        2,
      );
    }

    // ---------------------------------------------------------------------
    // Shared status store: one `/admin/status` snapshot read by the main
    // panel, the sidebar trailing badge, and the plugin settings card, so the
    // badge follows the panel without issuing a request of its own.
    // ---------------------------------------------------------------------
    function createStatusStore() {
      let snapshot = { status: null, error: null };
      const listeners = new Set();
      let retained = 0;
      let bgTimer = null;
      let bgInFlight = false;
      let primaryActive = false;
      let errorFallback = () => '';

      const emit = () => {
        for (const listener of Array.from(listeners)) {
          try {
            listener();
          } catch (_err) {
            // One broken subscriber must not keep the others from updating.
          }
        }
      };

      const getSnapshot = () => snapshot;

      const subscribe = (listener) => {
        if (typeof listener !== 'function') return () => {};
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      };

      /**
       * Publish the latest status. Passing `undefined` keeps the previous
       * status, so a failed read reports only its error.
       */
      const setStatus = (data, err) => {
        const nextStatus = data === undefined ? snapshot.status : data;
        const nextError = err === undefined || err === null
          ? null
          : String(typeof err === 'string' ? err : errorMessage(err));
        if (snapshot.status === nextStatus && snapshot.error === nextError) return;
        snapshot = { status: nextStatus, error: nextError };
        emit();
      };

      const fetchNow = async () => {
        if (bgInFlight) return;
        bgInFlight = true;
        try {
          const data = await apiFetch(ADMIN_STATUS, { method: 'GET' });
          setStatus(data, null);
        } catch (err) {
          setStatus(undefined, errorMessage(err) || errorFallback());
        } finally {
          bgInFlight = false;
        }
      };

      const isHidden = () => typeof document !== 'undefined' && document.hidden === true;

      const backgroundDelay = () => {
        const status = snapshot.status;
        const activeRuns = status && Number.isFinite(status.activeRuns) ? status.activeRuns : 0;
        return activeRuns > 0 ? BG_POLL_ACTIVE_MS : BG_POLL_IDLE_MS;
      };

      const scheduleBackgroundTick = () => {
        if (bgTimer !== null || retained <= 0 || primaryActive) return;
        bgTimer = setTimeout(backgroundTick, backgroundDelay());
      };

      function backgroundTick() {
        bgTimer = null;
        if (retained <= 0 || primaryActive) return;
        if (!isHidden()) void fetchNow();
        scheduleBackgroundTick();
      }

      /**
       * Hold the badge's background poll open while at least one caller retains
       * it. The poll only runs while no primary view is fetching on its own.
       */
      const retainBackground = () => {
        retained += 1;
        if (retained === 1) {
          if (!primaryActive && !isHidden() && snapshot.status === null) void fetchNow();
          scheduleBackgroundTick();
        }
        let released = false;
        return () => {
          if (released) return;
          released = true;
          retained = Math.max(0, retained - 1);
          if (retained === 0 && bgTimer !== null) {
            clearTimeout(bgTimer);
            bgTimer = null;
          }
        };
      };

      /**
       * Announce a mounted, self-polling primary view (the main panel or the
       * observatory page). While active the background poll stands down, so the
       * badge never issues a second `/admin/status` request.
       */
      const setPrimaryActive = (active) => {
        const next = Boolean(active);
        if (primaryActive === next) return;
        primaryActive = next;
        if (primaryActive) {
          if (bgTimer !== null) {
            clearTimeout(bgTimer);
            bgTimer = null;
          }
        } else {
          scheduleBackgroundTick();
        }
      };

      const setErrorFallback = (fn) => {
        if (typeof fn === 'function') errorFallback = fn;
      };

      return { getSnapshot, subscribe, setStatus, fetchNow, retainBackground, setPrimaryActive, setErrorFallback };
    }

    const statusStore = createStatusStore();

    function useStatusSnapshot() {
      const [snapshot, setSnapshot] = React.useState(() => statusStore.getSnapshot());
      React.useEffect(() => {
        setSnapshot(statusStore.getSnapshot());
        return statusStore.subscribe(() => setSnapshot(statusStore.getSnapshot()));
      }, []);
      return snapshot;
    }

    function useCopyState(t, onError) {
      const [copiedKey, setCopiedKey] = React.useState(null);
      const timer = React.useRef(null);
      React.useEffect(() => () => {
        if (timer.current) clearTimeout(timer.current);
      }, []);
      const copy = React.useCallback(async (key, text) => {
        try {
          await navigator.clipboard.writeText(text);
          setCopiedKey(key);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
        } catch (err) {
          if (typeof onError === 'function') onError(`${t('copyFailed')}${errorMessage(err)}`);
        }
      }, [t, onError]);
      return [copiedKey, copy];
    }

    function McpSetupSection({ t, socketPath, mcpEntryPath, copied, onCopy }) {
      const mcpJson = buildMcpJson(socketPath, mcpEntryPath);
      return h(
        'section',
        { style: styles.card },
        h(
          'div',
          { style: styles.row },
          h('h4', { style: styles.sectionTitle }, t('mcpTitle')),
          h(
            'button',
            { type: 'button', style: styles.btnSecondary, onClick: () => onCopy(mcpJson) },
            copied ? t('copied') : t('copyMcpJson'),
          ),
        ),
        h('div', { style: styles.muted }, t('mcpHint')),
        h('pre', { style: styles.codeBox, 'aria-label': t('mcpTitle') }, mcpJson),
      );
    }

    function statusInfo(t, status) {
      if (status === 'running') return { tone: 'info', label: t('statusRunning') };
      if (status === 'completed') return { tone: 'ok', label: t('statusCompleted') };
      if (status === 'failed') return { tone: 'err', label: t('statusFailed') };
      if (status === 'cancelled') return { tone: 'warn', label: t('statusCancelled') };
      return { tone: 'neutral', label: t('statusQueued') };
    }

    function profileText(t, profile) {
      if (profile === 'readonly') return t('profileReadonly');
      if (profile === 'workspace') return t('profileWorkspace');
      return t('profileNone');
    }

    function runtimeText(t, runtime) {
      if (runtime === 'direct') return t('runtimeDirect');
      if (runtime === 'bun') return t('runtimeBun');
      if (runtime === 'psychoscript') return t('runtimePsychoscript');
      if (runtime === 'jillclimb') return t('runtimeJillclimb');
      return t('runtimeNone');
    }

    function runDisplayName(run) {
      return (run && (run.label || run.runId)) || '—';
    }

    function batchDisplayName(batch, t) {
      return batch.label || t('batchFallbackLabel', { id: batch.batchId });
    }

    const styles = {
      root: { display: 'flex', flexDirection: 'column', gap: '14px', padding: '16px 0', fontSize: '13px', lineHeight: 1.5 },
      card: { border: '1px solid var(--border-subtle, rgba(128,128,128,0.25))', borderRadius: '10px', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px' },
      subCard: { border: '1px solid var(--border-subtle, rgba(128,128,128,0.2))', borderRadius: '8px', overflow: 'hidden' },
      row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' },
      inline: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      spacer: { flex: '1 1 auto' },
      title: { margin: 0, fontSize: '16px', fontWeight: 600 },
      sectionTitle: { margin: 0, fontSize: '14px', fontWeight: 600 },
      subHeading: { fontSize: '12px', fontWeight: 600, opacity: 0.85 },
      muted: { opacity: 0.72, fontSize: '12px' },
      errorBanner: { border: '1px solid rgba(239, 68, 68, 0.45)', background: 'rgba(239, 68, 68, 0.08)', color: '#ef4444', borderRadius: '8px', padding: '8px 12px', fontSize: '12px', overflowWrap: 'anywhere' },
      noticeBanner: { border: '1px solid rgba(16, 185, 129, 0.4)', background: 'rgba(16, 185, 129, 0.08)', color: '#10b981', borderRadius: '8px', padding: '8px 12px', fontSize: '12px' },
      badge: (tone) => {
        const map = {
          ok: { background: 'rgba(52, 211, 153, 0.16)', color: '#10b981' },
          warn: { background: 'rgba(245, 158, 11, 0.18)', color: '#d97706' },
          err: { background: 'rgba(239, 68, 68, 0.16)', color: '#ef4444' },
          info: { background: 'rgba(59, 130, 246, 0.16)', color: '#3b82f6' },
          neutral: { background: 'rgba(148, 163, 184, 0.18)', color: 'inherit' },
        };
        return {
          display: 'inline-flex',
          alignItems: 'center',
          padding: '2px 8px',
          borderRadius: '999px',
          fontSize: '11px',
          fontWeight: 500,
          whiteSpace: 'nowrap',
          ...(map[tone] || map.neutral),
        };
      },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '12px', padding: '6px 8px', borderRadius: '6px', background: 'rgba(128,128,128,0.1)', wordBreak: 'break-all' },
      monoInline: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '11px', opacity: 0.72, overflowWrap: 'anywhere' },
      statGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px' },
      statBox: { padding: '8px 10px', borderRadius: '6px', background: 'rgba(128,128,128,0.08)', display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 },
      statValue: { fontSize: '14px', fontWeight: 600, fontVariantNumeric: 'tabular-nums', overflow: 'hidden', textOverflow: 'ellipsis' },
      toggle: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer' },
      laneList: { display: 'flex', flexDirection: 'column', gap: '8px' },
      laneRow: { display: 'flex', flexDirection: 'column', gap: '6px', padding: '8px 10px', borderRadius: '8px', background: 'rgba(128,128,128,0.06)' },
      laneHead: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      laneControls: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
      barTrack: { flex: '1 1 140px', height: '8px', minWidth: '100px', borderRadius: '999px', background: 'rgba(128,128,128,0.18)', overflow: 'hidden' },
      barFill: { height: '100%', borderRadius: '999px', transition: 'width 0.25s ease' },
      batchBar: { flex: '1 1 100%', height: '4px', borderRadius: '999px', background: 'rgba(128,128,128,0.18)', overflow: 'hidden' },
      laneLimit: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px' },
      numInput: { width: '64px', padding: '4px 6px', borderRadius: '6px', border: '1px solid var(--border-subtle, rgba(128,128,128,0.35))', background: 'transparent', color: 'inherit', fontSize: '12px', fontVariantNumeric: 'tabular-nums' },
      batchList: { display: 'flex', flexDirection: 'column', gap: '8px' },
      batchHead: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', padding: '8px 10px', background: 'rgba(128,128,128,0.06)' },
      toggleBtn: { display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 6px', borderRadius: '6px', border: '1px solid transparent', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '12px' },
      caret: { display: 'inline-block', width: '10px', fontSize: '11px', opacity: 0.75 },
      batchRuns: { display: 'flex', flexDirection: 'column' },
      runRow: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', padding: '8px 10px', borderTop: '1px solid var(--border-subtle, rgba(128,128,128,0.12))' },
      runMain: { display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 260px', minWidth: 0 },
      runName: { fontSize: '12px', fontWeight: 600, overflowWrap: 'anywhere' },
      runActions: { display: 'flex', alignItems: 'center', gap: '6px' },
      runError: { fontSize: '11px', color: '#ef4444', overflowWrap: 'anywhere' },
      codeBox: { margin: 0, padding: '10px 12px', borderRadius: '8px', background: 'rgba(128,128,128,0.1)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '11px', lineHeight: 1.45, overflowX: 'auto', whiteSpace: 'pre' },
      btnPrimary: { padding: '6px 12px', borderRadius: '6px', border: '1px solid transparent', background: 'var(--accent, #2563eb)', color: '#ffffff', cursor: 'pointer', fontSize: '12px', fontWeight: 500 },
      btnSecondary: { padding: '5px 10px', borderRadius: '6px', border: '1px solid var(--border-subtle, rgba(128,128,128,0.35))', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '12px' },
      btnDanger: { padding: '5px 10px', borderRadius: '6px', border: '1px solid rgba(239, 68, 68, 0.45)', background: 'rgba(239, 68, 68, 0.08)', color: '#ef4444', cursor: 'pointer', fontSize: '12px' },
      settingsRoot: { display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '13px', lineHeight: 1.5 },
      mainShell: {
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        color: 'var(--dsw-alias-label-primary, inherit)',
        background: 'var(--dsw-alias-bg-base, transparent)',
      },
      mainViewport: { flex: 1, minHeight: 0, overflow: 'auto', scrollbarGutter: 'stable' },
      mainColumn: { maxWidth: '960px', margin: '0 auto', padding: '0 clamp(20px, 4vw, 48px) 48px', boxSizing: 'border-box' },
      mainHeader: { display: 'flex', flexDirection: 'column', gap: '6px', paddingBottom: '16px' },
      mainTitle: { fontSize: '20px', lineHeight: '28px', fontWeight: 500, margin: 0 },
      mainSubtitle: { margin: 0, fontSize: '13px', lineHeight: 1.5, opacity: 0.72 },
    };

    /**
     * Disabled buttons must look unmistakably inert: browsers do not dim styled
     * buttons on their own, so every `disabled` button uses this wrapper.
     */
    function btnStyle(base, disabled) {
      return disabled ? { ...base, opacity: 0.36, cursor: 'not-allowed', filter: 'grayscale(0.35)' } : base;
    }

    // ---------------------------------------------------------------------
    // Left-sidebar global panel contributions.
    // ---------------------------------------------------------------------

    /**
     * Decorative sidebar glyph: a direct `<svg>` element, with no wrapper, so
     * the row's glyph slot keeps it on the label baseline like every official
     * panel icon.
     */
    function SwarmPanelIcon({ size }) {
      const edge = size || 16;
      return h(
        'svg',
        {
          xmlns: 'http://www.w3.org/2000/svg',
          viewBox: '0 0 24 24',
          width: edge,
          height: edge,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          style: { display: 'block', flexShrink: 0 },
        },
        h('path', { d: 'M12 2.8 19.97 7.4 19.97 16.6 12 21.2 4.03 16.6 4.03 7.4Z' }),
        h('path', { d: 'M12 12 12 6.4M12 12 7.2 15.2M12 12 16.8 15.2', strokeWidth: 1.3 }),
        h('circle', { cx: 12, cy: 12, r: 1.9, fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: 12, cy: 6.4, r: 1.5, fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: 7.2, cy: 15.2, r: 1.5, fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: 16.8, cy: 15.2, r: 1.5, fill: 'currentColor', stroke: 'none' }),
      );
    }

    const trailingStyles = {
      pill: (active) => ({
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1px 6px',
        borderRadius: '999px',
        fontSize: '11px',
        fontWeight: 600,
        lineHeight: '16px',
        fontVariantNumeric: 'tabular-nums',
        background: active ? 'rgba(59,130,246,0.22)' : 'rgba(59,130,246,0.16)',
        color: '#3b82f6',
      }),
      corner: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: '14px',
        height: '14px',
        padding: '0 3px',
        borderRadius: '999px',
        fontSize: '10px',
        fontWeight: 600,
        lineHeight: '14px',
        textAlign: 'center',
        background: '#3b82f6',
        color: '#ffffff',
        boxSizing: 'border-box',
      },
    };

    /**
     * Non-interactive active-run count at the end of the panel's nav row. It
     * subscribes to the shared status store and keeps the badge's background
     * poll alive while mounted (the poll pauses whenever the main panel polls).
     */
    function SwarmPanelTrailing({ wide, active, t }) {
      React.useEffect(() => statusStore.retainBackground(), []);
      const snapshot = useStatusSnapshot();
      const status = snapshot.status;
      const activeRuns = status && Number.isFinite(status.activeRuns) ? status.activeRuns : 0;
      if (activeRuns <= 0) return null;
      const text = activeRuns > 99 ? '99+' : String(activeRuns);
      const label = typeof t === 'function' ? t('activeCountAria', { count: activeRuns }) : `${activeRuns} active runs`;
      return h(
        'span',
        {
          'data-dsh-swarm-badge': wide ? 'pill' : 'corner',
          title: label,
          style: wide ? trailingStyles.pill(active) : trailingStyles.corner,
        },
        text,
      );
    }

    /** Full-page Observatory panel: the shell official global panels use. */
    function SwarmMainPanel({ t, onOpenSession }) {
      const isDarwin = typeof document !== 'undefined'
        && document.documentElement
        && document.documentElement.getAttribute('data-platform') === 'darwin';
      return h(
        'div',
        { style: styles.mainShell, 'data-dsh-swarm-panel': '' },
        h(
          'div',
          { style: styles.mainViewport },
          h(
            'div',
            { style: styles.mainColumn },
            h(
              'header',
              {
                'data-window-drag': '',
                style: {
                  ...styles.mainHeader,
                  paddingTop: isDarwin ? 'calc(28px + var(--dsh-frame-top-clearance, 0px))' : '28px',
                },
              },
              h('h1', { style: styles.mainTitle }, t('title')),
            ),
            h(SwarmObservatoryPage, { t, standalone: true, onOpenSession }),
          ),
        ),
      );
    }

    /**
     * Entry in the Plugins page for this bundle: a compact summary that opens
     * the dedicated panel, falling back to the full inline body when no shell
     * layout can select panels.
     */
    function SwarmPluginSettingsCard({ t, openPanel, onOpenSession }) {
      if (typeof openPanel !== 'function') return h(SwarmObservatoryPage, { t, onOpenSession });
      return h(SwarmPluginSettingsSummary, { t, openPanel });
    }

    function SwarmPluginSettingsSummary({ t, openPanel }) {
      const snapshot = useStatusSnapshot();
      const [refreshing, setRefreshing] = React.useState(false);
      const [copyError, setCopyError] = React.useState(null);
      const [copiedKey, copyText] = useCopyState(t, setCopyError);
      const status = snapshot.status;
      const error = snapshot.error;
      const activeRuns = status && Number.isFinite(status.activeRuns) ? status.activeRuns : 0;
      const trackedRuns = status && Number.isFinite(status.trackedRuns) ? status.trackedRuns : 0;
      const trackedBatches = status && Number.isFinite(status.trackedBatches) ? status.trackedBatches : 0;

      React.useEffect(() => {
        void statusStore.fetchNow();
      }, []);

      const refresh = async () => {
        setRefreshing(true);
        try {
          await statusStore.fetchNow();
        } finally {
          setRefreshing(false);
        }
      };

      return h(
        'div',
        { style: styles.settingsRoot, 'data-dsh-swarm-settings': '' },
        h(
          'section',
          { style: styles.card },
          h(
            'div',
            { style: styles.row },
            h(
              'div',
              { style: styles.inline },
              h('h4', { style: styles.sectionTitle }, t('title')),
              status && h(
                'span',
                { style: styles.badge(status.listening ? 'ok' : 'err'), role: 'status' },
                status.listening ? t('statusListening') : t('statusStopped'),
              ),
            ),
            h(
              'button',
              { type: 'button', style: styles.btnPrimary, onClick: () => openPanel() },
              t('openObservatory'),
            ),
          ),
          h('div', { style: styles.muted }, t('settingsHint')),
          error && h('div', { role: 'alert', style: styles.errorBanner }, `${t('errorPrefix')}${error}`),
          copyError && h('div', { role: 'alert', style: styles.errorBanner }, copyError),
          h(
            'div',
            { style: styles.inline },
            h('span', { style: styles.monoInline }, status && status.socketPath ? status.socketPath : '—'),
            h('span', { style: styles.muted }, `${t('statPid')} ${status && Number.isFinite(status.pid) ? status.pid : '—'}`),
            h('span', { style: styles.muted }, `${t('statActive')} ${formatNumber(activeRuns)}`),
            h('span', { style: styles.muted }, t('trackedValue', { runs: trackedRuns, batches: trackedBatches })),
            h('span', { style: styles.spacer }),
            h(
              'button',
              { type: 'button', style: btnStyle(styles.btnSecondary, refreshing), disabled: refreshing, onClick: () => void refresh() },
              refreshing ? t('refreshing') : t('refresh'),
            ),
          ),
        ),
        h(McpSetupSection, {
          t,
          socketPath: status && status.socketPath,
          mcpEntryPath: status && status.mcpEntryPath,
          copied: copiedKey === 'mcp',
          onCopy: (json) => void copyText('mcp', json),
        }),
      );
    }

    function StatBox({ label, value, hint }) {
      return h(
        'div',
        { style: styles.statBox },
        h('div', { style: styles.muted }, label),
        h('strong', { style: styles.statValue, title: typeof value === 'string' ? value : undefined }, value),
        hint && h('div', { style: styles.muted }, hint),
      );
    }

    function LaneRow({ laneKey, label, info, value, onChange, t, busy }) {
      const limit = Number.isFinite(info.limit) ? info.limit : 0;
      const active = Number.isFinite(info.active) ? info.active : 0;
      const queued = Number.isFinite(info.queued) ? info.queued : 0;
      const ratio = limit > 0 ? active / limit : 0;
      const fillColor = ratio >= 1 ? '#ef4444' : ratio >= 0.75 ? '#f59e0b' : '#3b82f6';
      return h(
        'div',
        { style: styles.laneRow },
        h(
          'div',
          { style: styles.laneHead },
          h('strong', { style: { fontSize: '12px' } }, label),
          h('span', { style: styles.muted }, t('laneOccupied', { active, limit })),
          h(
            'span',
            { style: styles.badge(queued > 0 ? 'warn' : 'neutral') },
            queued > 0 ? t('laneQueued', { count: queued }) : t('laneNoQueue'),
          ),
        ),
        h(
          'div',
          { style: styles.laneControls },
          h(
            'div',
            {
              style: styles.barTrack,
              role: 'progressbar',
              'aria-label': label,
              'aria-valuemin': 0,
              'aria-valuemax': limit,
              'aria-valuenow': active,
            },
            h('div', {
              style: { ...styles.barFill, width: `${Math.min(100, Math.round(ratio * 100))}%`, background: fillColor },
            }),
          ),
          h(
            'label',
            { style: styles.laneLimit },
            h('span', { style: styles.muted }, t('laneLimitLabel')),
            h('input', {
              type: 'number',
              min: 1,
              max: 64,
              step: 1,
              style: styles.numInput,
              disabled: busy,
              value,
              'aria-label': t('laneLimitAria', { lane: label }),
              onChange: (e) => onChange(laneKey, e.target.value),
            }),
          ),
        ),
      );
    }

    function RunRow({ run, t, busy, onCancel, onDispose, onOpenSession }) {
      const info = statusInfo(t, run.status);
      const name = runDisplayName(run);
      const isActive = run.status === 'queued' || run.status === 'running';
      const canCancel = isActive && !run.disposed;
      const canDispose = !isActive && !run.disposed;
      const hasSession = Boolean(run.sessionId);
      const canOpenSession = typeof onOpenSession === 'function' && (!run.ephemeral || !run.disposed);
      const openSessionTitle = run.ephemeral && run.disposed ? t('ephemeralDisposedHint') : undefined;
      const durationMs = runDurationMs(run);
      const tokens = runTokens(run);
      const meta = [];
      if (run.provider || run.model) meta.push(`${run.provider || '?'} / ${run.model || '?'}`);
      meta.push(profileText(t, run.profile));
      if (run.runtime && run.runtime !== 'none') {
        meta.push(runtimeText(t, run.runtime));
      }
      meta.push(t('stepsValue', { count: Number.isFinite(run.steps) ? run.steps : 0 }));
      meta.push(`${t('tokensLabel')} ${tokens === null ? '—' : formatNumber(tokens)}`);
      meta.push(`${t('durationLabel')} ${durationMs === null ? '—' : formatDuration(durationMs)}`);

      return h(
        'div',
        { style: styles.runRow },
        h(
          'div',
          { style: styles.runMain },
          h(
            'div',
            { style: styles.inline },
            h('strong', { style: styles.runName, title: run.runId }, name),
            run.label && h('span', { style: styles.monoInline }, run.runId),
            h('span', { style: styles.badge(info.tone) }, info.label),
            h('span', { style: styles.badge('neutral') }, run.ephemeral ? t('ephemeralTag') : t('persistedTag')),
            run.disposed && h('span', { style: styles.badge('neutral') }, t('disposedTag')),
          ),
          h('div', { style: styles.muted }, meta.join(' · ')),
          h(
            'div',
            { style: styles.inline },
            h('span', { style: styles.muted }, t('lastToolLabel')),
            run.lastTool
              ? h('span', { style: styles.monoInline }, run.lastTool)
              : h('span', { style: styles.muted }, t('noTool')),
            run.lastTool && run.lastToolLane && h('span', { style: styles.badge('neutral') }, run.lastToolLane),
          ),
          run.error && h('div', { style: styles.runError, title: run.error }, `${t('errorLabel')}: ${summarize(run.error)}`),
        ),
        h(
          'div',
          { style: styles.runActions },
          hasSession &&
            h(
              'button',
              {
                type: 'button',
                style: btnStyle(styles.btnSecondary, !canOpenSession),
                disabled: !canOpenSession,
                title: openSessionTitle,
                onClick: () => {
                  if (canOpenSession) onOpenSession(run.sessionId);
                },
              },
              t('openSession'),
            ),
          // Settled, disposed rows never look like they still need manual disposal.
          !run.disposed &&
            h(
              'button',
              { type: 'button', style: btnStyle(styles.btnSecondary, busy || !canCancel), disabled: busy || !canCancel, onClick: () => onCancel(run) },
              t('cancel'),
            ),
          !run.disposed &&
            h(
              'button',
              { type: 'button', style: btnStyle(styles.btnDanger, busy || !canDispose), disabled: busy || !canDispose, onClick: () => onDispose(run) },
              t('dispose'),
            ),
        ),
      );
    }

    function BatchGroup({ batch, t, busy, expanded, onToggle, onCancel, onDispose, onCancelRun, onDisposeRun, onOpenSession }) {
      const runs = Array.isArray(batch.runs) ? batch.runs : [];
      const total = Number.isFinite(batch.total) ? batch.total : runs.length;
      const settled = (batch.completed || 0) + (batch.failed || 0) + (batch.cancelled || 0);
      const ratio = total > 0 ? settled / total : 0;
      const hasActive = (batch.queued || 0) + (batch.running || 0) > 0;
      const hasDisposable = runs.some((r) => r.status !== 'queued' && r.status !== 'running' && !r.disposed);
      const counts = [
        ['countQueued', batch.queued, 'neutral'],
        ['countRunning', batch.running, 'info'],
        ['countCompleted', batch.completed, 'ok'],
        ['countFailed', batch.failed, 'err'],
        ['countCancelled', batch.cancelled, 'warn'],
      ];

      return h(
        'div',
        { style: styles.subCard },
        h(
          'div',
          { style: styles.batchHead },
          h(
            'button',
            {
              type: 'button',
              style: styles.toggleBtn,
              'aria-expanded': expanded,
              'aria-label': t(expanded ? 'collapseBatch' : 'expandBatch'),
              onClick: () => onToggle(batch.batchId),
            },
            h('span', { style: styles.caret, 'aria-hidden': 'true' }, expanded ? '▾' : '▸'),
            h('strong', { style: { fontSize: '12px' } }, batchDisplayName(batch, t)),
          ),
          h('span', { style: styles.badge(batch.done ? 'ok' : 'info') }, batch.done ? t('batchDone') : t('batchInProgress')),
          h('span', { style: styles.muted }, t('batchConcurrency', { count: batch.concurrency })),
          h('span', { style: styles.muted }, t('batchProgress', { settled, total })),
          counts
            .filter(([, n]) => Number(n) > 0)
            .map(([key, n, tone]) => h('span', { key, style: styles.badge(tone) }, t(key, { count: n }))),
          h('span', { style: styles.spacer }),
          // Once every run in the batch is disposed, drop the batch actions so
          // settled batches never look like they still need handling.
          (hasActive || hasDisposable) &&
            h(
              'button',
              { type: 'button', style: btnStyle(styles.btnSecondary, busy || !hasActive), disabled: busy || !hasActive, onClick: () => onCancel(batch) },
              t('cancelBatch'),
            ),
          (hasActive || hasDisposable) &&
            h(
              'button',
              { type: 'button', style: btnStyle(styles.btnDanger, busy || !hasDisposable), disabled: busy || !hasDisposable, onClick: () => onDispose(batch) },
              t('disposeBatch'),
            ),
          h(
            'div',
            { style: styles.batchBar, role: 'progressbar', 'aria-label': batchDisplayName(batch, t), 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': settled },
            h('div', {
              style: {
                ...styles.barFill,
                width: `${Math.round(ratio * 100)}%`,
                background: batch.done ? '#10b981' : '#3b82f6',
              },
            }),
          ),
        ),
        expanded &&
          h(
            'div',
            { style: styles.batchRuns },
            runs.length === 0
              ? h('div', { style: { ...styles.runRow, ...styles.muted } }, t('noRuns'))
              : runs.map((run) =>
                  h(RunRow, { key: run.runId, run, t, busy, onCancel: onCancelRun, onDispose: onDisposeRun, onOpenSession }),
                ),
          ),
      );
    }

    function SwarmObservatoryPage({ t, standalone: standaloneShell, onOpenSession }) {
      const [status, setStatus] = React.useState(null);
      const [loading, setLoading] = React.useState(true);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState(null);
      const [notice, setNotice] = React.useState(null);
      const [copiedKey, setCopiedKey] = React.useState(null);
      const [autoRefresh, setAutoRefresh] = React.useState(true);
      const [laneDraft, setLaneDraft] = React.useState({});
      const [collapsed, setCollapsed] = React.useState({});

      const busyRef = React.useRef(false);
      busyRef.current = busy;
      const noticeTimer = React.useRef(null);

      const loadStatus = React.useCallback(async (options) => {
        const silent = Boolean(options && options.silent);
        if (!silent) setLoading(true);
        try {
          const data = await apiFetch(ADMIN_STATUS, { method: 'GET' });
          setStatus(data);
          setError(null);
          statusStore.setStatus(data, null);
        } catch (err) {
          setError(errorMessage(err));
          statusStore.setStatus(undefined, errorMessage(err));
        } finally {
          if (!silent) setLoading(false);
        }
      }, []);

      React.useEffect(() => {
        statusStore.setPrimaryActive(true);
        return () => statusStore.setPrimaryActive(false);
      }, []);

      React.useEffect(() => {
        void loadStatus();
      }, [loadStatus]);

      const activeRuns = status && Number.isFinite(status.activeRuns) ? status.activeRuns : 0;
      const pollMs = activeRuns > 0 ? POLL_ACTIVE_MS : POLL_IDLE_MS;

      React.useEffect(() => {
        if (!autoRefresh) return undefined;
        const id = setInterval(() => {
          if (busyRef.current) return;
          if (typeof document !== 'undefined' && document.hidden) return;
          void loadStatus({ silent: true });
        }, pollMs);
        return () => clearInterval(id);
      }, [autoRefresh, pollMs, loadStatus]);

      React.useEffect(() => {
        return () => {
          if (noticeTimer.current) clearTimeout(noticeTimer.current);
        };
      }, []);

      const flashNotice = React.useCallback((message) => {
        setNotice(message);
        if (noticeTimer.current) clearTimeout(noticeTimer.current);
        noticeTimer.current = setTimeout(() => setNotice(null), 2400);
      }, []);

      const postAdmin = React.useCallback(
        async (url, body) => {
          setBusy(true);
          setError(null);
          try {
            const res = await apiFetch(url, { method: 'POST', body: JSON.stringify(body) });
            await loadStatus({ silent: true });
            return res;
          } catch (err) {
            setError(errorMessage(err));
            return null;
          } finally {
            setBusy(false);
          }
        },
        [loadStatus],
      );

      const requestCancel = async (body, confirmText) => {
        if (confirmText && !window.confirm(confirmText)) return;
        const res = await postAdmin(ADMIN_CANCEL, body);
        if (!res) return;
        const ids = Array.isArray(res.cancelledRunIds) ? res.cancelledRunIds : [];
        flashNotice(ids.length > 0 ? t('cancelledCount', { count: ids.length }) : t('nothingAffected'));
      };

      const requestDispose = async (body, confirmText) => {
        if (confirmText && !window.confirm(confirmText)) return;
        const res = await postAdmin(ADMIN_DISPOSE, body);
        if (!res) return;
        const ids = Array.isArray(res.disposedRunIds) ? res.disposedRunIds : [];
        flashNotice(ids.length > 0 ? t('disposedCount', { count: ids.length }) : t('nothingAffected'));
      };

      const requestClearHistory = async (fallbackCount) => {
        if (!window.confirm(t('confirmClearHistory'))) return;
        const res = await postAdmin(ADMIN_CLEAR_HISTORY, {});
        if (!res) return;
        const count = Array.isArray(res.clearedRunIds)
          ? res.clearedRunIds.length
          : Array.isArray(res.cleared)
            ? res.cleared.length
            : Number.isFinite(res.cleared)
              ? res.cleared
              : Number.isFinite(res.clearedCount)
                ? res.clearedCount
                : fallbackCount;
        flashNotice(t('clearedHistoryCount', { count }));
      };

      const handleLaneChange = (laneKey, value) => {
        setLaneDraft((prev) => ({ ...prev, [laneKey]: value }));
      };

      const handleSaveLimits = async () => {
        if (!status) return;
        const lanes = status.lanes || {};
        const body = {};
        for (const laneKey of LANES) {
          const info = lanes[laneKey] || {};
          const raw = laneDraft[laneKey] !== undefined ? laneDraft[laneKey] : String(info.limit !== undefined ? info.limit : '');
          const parsed = Number(raw);
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > 64) {
            setError(t('laneInvalid'));
            return;
          }
          body[laneKey] = parsed;
        }
        const res = await postAdmin(ADMIN_LANES, body);
        if (!res) return;
        if (res.lanes) {
          setStatus((prev) => (prev ? { ...prev, lanes: res.lanes } : prev));
          statusStore.setStatus(status ? { ...status, lanes: res.lanes } : status, null);
        }
        setLaneDraft({});
        flashNotice(t('lanesSaved'));
      };

      const copyText = async (key, text) => {
        try {
          await navigator.clipboard.writeText(text);
          setCopiedKey(key);
          setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
        } catch (err) {
          setError(`${t('copyFailed')}${errorMessage(err)}`);
        }
      };

      const toggleBatch = (batchId) => {
        setCollapsed((prev) => ({ ...prev, [batchId]: !prev[batchId] }));
      };

      // Inside the global panel the shell header already carries the title and
      // the surrounding padding, so the page drops both of its own.
      const pageRoot = standaloneShell ? { ...styles.root, padding: 0 } : styles.root;

      if (loading && !status) {
        return h('div', { style: pageRoot }, h('span', { style: styles.muted }, t('loading')));
      }

      if (!status) {
        return h(
          'div',
          { style: pageRoot },
          !standaloneShell && h('h3', { style: styles.title }, t('title')),
          h('div', { role: 'alert', style: styles.errorBanner }, `${t('errorPrefix')}${error || t('unknownError')}`),
          h(
            'div',
            null,
            h(
              'button',
              { type: 'button', style: styles.btnSecondary, onClick: () => void loadStatus() },
              t('retry'),
            ),
          ),
        );
      }

      const lanes = status.lanes || {};
      const batches = Array.isArray(status.batches) ? status.batches : [];
      const standalone = Array.isArray(status.standaloneRuns) ? status.standaloneRuns : [];
      const disposedCount =
        batches.reduce(
          (acc, batch) => acc + (Array.isArray(batch.runs) ? batch.runs.filter((r) => r && r.disposed).length : 0),
          0,
        ) + standalone.filter((r) => r && r.disposed).length;
      const totals = status.totals || {};
      const mcpJson = buildMcpJson(status.socketPath, status.mcpEntryPath);

      return h(
        'div',
        { style: pageRoot, 'data-dsh-swarm-observatory': '', 'aria-busy': busy ? 'true' : 'false' },
        error && h('div', { role: 'alert', style: styles.errorBanner }, `${t('errorPrefix')}${error}`),
        notice && h('div', { role: 'status', 'aria-live': 'polite', style: styles.noticeBanner }, notice),

        // 1. Header + status strip
        h(
          'section',
          { style: styles.card },
          h(
            'div',
            { style: styles.row },
            h(
              'div',
              { style: styles.inline },
              !standaloneShell && h('h3', { style: styles.title }, t('title')),
              h(
                'span',
                { style: styles.badge(status.listening ? 'ok' : 'err'), role: 'status' },
                status.listening ? t('statusListening') : t('statusStopped'),
              ),
            ),
            h(
              'div',
              { style: styles.inline },
              h(
                'label',
                { style: styles.toggle },
                h('input', {
                  type: 'checkbox',
                  checked: autoRefresh,
                  onChange: (e) => setAutoRefresh(e.target.checked),
                }),
                h('span', null, t('autoRefresh')),
                h('span', { style: styles.muted }, `(${t('autoRefreshInterval', { seconds: Math.round(pollMs / 1000) })})`),
              ),
              h(
                'button',
                {
                  type: 'button',
                  style: btnStyle(styles.btnSecondary, loading || busy),
                  disabled: loading || busy,
                  onClick: () => void loadStatus(),
                },
                loading ? t('refreshing') : t('refresh'),
              ),
            ),
          ),
          h('div', { style: styles.muted }, t('subtitle')),
          h(
            'div',
            null,
            h('div', { style: styles.muted }, t('statSocket')),
            h('div', { style: styles.mono }, status.socketPath || '—'),
          ),
          h(
            'div',
            { style: styles.statGrid },
            h(StatBox, { label: t('statPid'), value: Number.isFinite(status.pid) ? String(status.pid) : '—' }),
            h(StatBox, { label: t('statRss'), value: formatBytes(status.rssBytes) }),
            h(StatBox, { label: t('statActive'), value: formatNumber(activeRuns) }),
            h(StatBox, {
              label: t('statTokens'),
              value: formatNumber(totals.totalTokens),
              hint: t('tokensBreakdown', {
                input: formatNumber(totals.inputTokens),
                output: formatNumber(totals.outputTokens),
              }),
            }),
            h(StatBox, {
              label: t('statTracked'),
              value: t('trackedValue', {
                runs: Number.isFinite(status.trackedRuns) ? status.trackedRuns : 0,
                batches: Number.isFinite(status.trackedBatches) ? status.trackedBatches : 0,
              }),
            }),
          ),
        ),

        // 2. Resource lanes
        h(
          'section',
          { style: styles.card },
          h(
            'div',
            { style: styles.row },
            h('h4', { style: styles.sectionTitle }, t('lanesTitle')),
            h(
              'button',
              { type: 'button', style: btnStyle(styles.btnPrimary, busy), disabled: busy, onClick: () => void handleSaveLimits() },
              t('saveLimits'),
            ),
          ),
          h('div', { style: styles.muted }, t('lanesHint')),
          h(
            'div',
            { style: styles.laneList },
            LANES.map((laneKey) => {
              const info = lanes[laneKey] || {};
              return h(LaneRow, {
                key: laneKey,
                laneKey,
                label: t(LANE_LABEL_KEYS[laneKey]),
                info,
                value:
                  laneDraft[laneKey] !== undefined
                    ? laneDraft[laneKey]
                    : Number.isFinite(info.limit)
                      ? String(info.limit)
                      : '',
                onChange: handleLaneChange,
                t,
                busy,
              });
            }),
          ),
        ),

        // 3. Emergency controls
        h(
          'section',
          { style: styles.card },
          h('h4', { style: styles.sectionTitle }, t('emergencyTitle')),
          h('div', { style: styles.muted }, t('emergencyHint')),
          h(
            'div',
            { style: styles.inline },
            h(
              'button',
              {
                type: 'button',
                style: btnStyle(styles.btnDanger, busy || activeRuns === 0),
                disabled: busy || activeRuns === 0,
                onClick: () => void requestCancel({ all: true }, t('confirmCancelAll')),
              },
              t('cancelAll'),
            ),
            h(
              'button',
              {
                type: 'button',
                style: btnStyle(styles.btnDanger, busy),
                disabled: busy,
                onClick: () => void requestDispose({ all: true }, t('confirmDisposeAll')),
              },
              t('disposeAll'),
            ),
          ),
        ),

        // 4. Live batches & standalone runs
        h(
          'section',
          { style: styles.card },
          h(
            'div',
            { style: styles.row },
            h('h4', { style: styles.sectionTitle }, t('liveTitle')),
            h(
              'div',
              { style: styles.inline },
              h('span', { style: styles.muted }, t('liveSummary', { batches: batches.length, standalone: standalone.length })),
              h(
                'button',
                {
                  type: 'button',
                  style: btnStyle(styles.btnSecondary, busy || disposedCount === 0),
                  disabled: busy || disposedCount === 0,
                  onClick: () => void requestClearHistory(disposedCount),
                },
                t('clearHistory'),
              ),
            ),
          ),
          h('div', { style: styles.muted }, t('liveHint')),
          batches.length === 0 && standalone.length === 0
            ? h('div', { style: styles.muted }, t('noRuns'))
            : h(
                React.Fragment,
                null,
                batches.length > 0 &&
                  h(
                    'div',
                    { style: styles.batchList },
                    batches.map((batch) =>
                      h(BatchGroup, {
                        key: batch.batchId,
                        batch,
                        t,
                        busy,
                        expanded: !collapsed[batch.batchId],
                        onToggle: toggleBatch,
                        onCancel: (b) => void requestCancel({ batchId: b.batchId }, t('confirmCancelBatch', { label: batchDisplayName(b, t) })),
                        onDispose: (b) => void requestDispose({ batchId: b.batchId }, t('confirmDisposeBatch', { label: batchDisplayName(b, t) })),
                        onCancelRun: (r) => void requestCancel({ runId: r.runId }, t('confirmCancelRun', { label: runDisplayName(r) })),
                        onDisposeRun: (r) => void requestDispose({ runId: r.runId }, t('confirmDisposeRun', { label: runDisplayName(r) })),
                        onOpenSession,
                      }),
                    ),
                  ),
                standalone.length > 0 &&
                  h(
                    'div',
                    { style: styles.batchList },
                    h('div', { style: styles.subHeading }, t('standaloneTitle')),
                    h(
                      'div',
                      { style: styles.subCard },
                      standalone.map((run) =>
                        h(RunRow, {
                          key: run.runId,
                          run,
                          t,
                          busy,
                          onCancel: (r) => void requestCancel({ runId: r.runId }, t('confirmCancelRun', { label: runDisplayName(r) })),
                          onDispose: (r) => void requestDispose({ runId: r.runId }, t('confirmDisposeRun', { label: runDisplayName(r) })),
                          onOpenSession,
                        }),
                      ),
                    ),
                  ),
              ),
        ),

        // 5. Quick MCP setup
        h(
          'section',
          { style: styles.card },
          h(
            'div',
            { style: styles.row },
            h('h4', { style: styles.sectionTitle }, t('mcpTitle')),
            h(
              'button',
              { type: 'button', style: styles.btnSecondary, onClick: () => void copyText('mcp', mcpJson) },
              copiedKey === 'mcp' ? t('copied') : t('copyMcpJson'),
            ),
          ),
          h('div', { style: styles.muted }, t('mcpHint')),
          h('pre', { style: styles.codeBox, 'aria-label': t('mcpTitle') }, mcpJson),
        ),
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('dshSwarm', DICT));
        const tBound = ctx.locale.bind ? ctx.locale.bind('dshSwarm') : (key) => DICT.zh[key] || key;
        statusStore.setErrorFallback(() => tBound('statusRequestFailed'));
        const resolveOpenPanel = () => {
          const layout = ctx.get ? ctx.get('layout') : ctx.layout;
          if (layout && typeof layout.selectPanel === 'function') {
            return () => layout.selectPanel(PANEL_ID);
          }
          return null;
        };
        // Resolves the host's workspace session opener lazily so the panel can
        // follow a uiWorkspace that is attached or replaced after mount.
        const resolveOpenSession = () => {
          const uiWorkspace = ctx.get ? ctx.get('uiWorkspace') : ctx.uiWorkspace;
          if (uiWorkspace && typeof uiWorkspace.openSession === 'function') {
            return (sessionId) => {
              const ws = ctx.get ? ctx.get('uiWorkspace') : ctx.uiWorkspace;
              if (ws && typeof ws.openSession === 'function') ws.openSession(sessionId);
            };
          }
          return null;
        };

        // 1. The full-height global main panel.
        ctx.slots.inject('main', () =>
          ctx.slots.register(
            {
              name: 'main',
              key: PANEL_ID,
              locale: 'dshSwarm',
            },
            ({ t }) => h(SwarmMainPanel, { t, onOpenSession: resolveOpenSession() }),
          ),
        );

        // 2. The left-sidebar global panel entry: glyph plus its accessible label.
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 20,
              locale: 'dshSwarm',
              label: () => tBound('panelLabel'),
            },
            SwarmPanelIcon,
          ),
        );

        // 3. The non-interactive active-run badge trailing that same nav row.
        ctx.slots.inject('sidebar.panellist.trailing', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist.trailing',
              id: PANEL_ID,
              locale: 'dshSwarm',
            },
            ({ t, wide, active }) => h(SwarmPanelTrailing, { t, wide, active }),
          ),
        );

        // 4. The Plugins page entry, which opens the dedicated panel.
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            {
              name: 'plugins.bundle.config',
              key: 'dsh-swarm-plugin',
              locale: 'dshSwarm',
            },
            ({ t }) => h(SwarmPluginSettingsCard, { t, openPanel: resolveOpenPanel(), onOpenSession: resolveOpenSession() }),
          ),
        );
      },
    };
  },
});
