window.__ModuleLoader__.load({
  id: 'dsh-swarm-plugin',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const ADMIN_STATUS = '/api/dsh-swarm/admin/status';
    const ADMIN_LANES = '/api/dsh-swarm/admin/lanes';
    const ADMIN_CANCEL = '/api/dsh-swarm/admin/cancel';
    const ADMIN_DISPOSE = '/api/dsh-swarm/admin/dispose';

    const LANES = ['llm', 'io-light', 'search', 'exec-heavy'];
    const LANE_LABEL_KEYS = {
      llm: 'laneLlm',
      'io-light': 'laneIoLight',
      search: 'laneSearch',
      'exec-heavy': 'laneExecHeavy',
    };
    const MCP_ENTRY = '/Users/herbin/Develop/dsh-swarm/packages/mcp/src/index.ts';
    const POLL_ACTIVE_MS = 2500;
    const POLL_IDLE_MS = 8000;

    const DICT = {
      zh: {
        title: 'Swarm 智能体集群',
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
        emergencyHint: '遇到失控或需要立即止损时使用：取消会中止全部活跃与排队任务，释放会回收已结束任务的 Agent 句柄与内存。',
        cancelAll: '取消全部活跃任务',
        disposeAll: '释放全部任务',
        confirmCancelAll: '确定取消全部活跃任务（含排队中）？该操作不可撤销。',
        confirmDisposeAll: '确定释放全部任务句柄？释放后将无法再读取任务结果。',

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
        profileNone: '无工具',
        profileReadonly: '只读',
        profileWorkspace: '工作区可写',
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
        nothingAffected: '没有需要处理的任务。',
        errorPrefix: '操作失败：',
        unknownError: '未知错误',
      },
      en: {
        title: 'Swarm Observatory',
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
        emergencyHint: 'Use when the swarm runs away or needs an immediate stop: Cancel aborts all active and queued runs; Dispose reclaims agent handles and memory for finished runs.',
        cancelAll: 'Cancel all active',
        disposeAll: 'Dispose all',
        confirmCancelAll: 'Cancel every active and queued run? This cannot be undone.',
        confirmDisposeAll: 'Dispose all run handles? Results will no longer be readable.',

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
        profileNone: 'No tools',
        profileReadonly: 'Read-only',
        profileWorkspace: 'Workspace write',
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
        nothingAffected: 'Nothing needed attention.',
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

    function buildMcpJson(socketPath) {
      return JSON.stringify(
        {
          mcpServers: {
            dsh_swarm: {
              command: 'bun',
              args: [MCP_ENTRY],
              env: { DSH_SWARM_SOCKET: socketPath || '' },
            },
          },
        },
        null,
        2,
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
    };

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

    function RunRow({ run, t, busy, onCancel, onDispose }) {
      const info = statusInfo(t, run.status);
      const name = runDisplayName(run);
      const isActive = run.status === 'queued' || run.status === 'running';
      const canCancel = isActive && !run.disposed;
      const canDispose = !isActive && !run.disposed;
      const durationMs = runDurationMs(run);
      const tokens = runTokens(run);
      const meta = [];
      if (run.provider || run.model) meta.push(`${run.provider || '?'} / ${run.model || '?'}`);
      meta.push(profileText(t, run.profile));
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
            run.ephemeral && h('span', { style: styles.badge('neutral') }, t('ephemeralTag')),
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
          h(
            'button',
            { type: 'button', style: styles.btnSecondary, disabled: busy || !canCancel, onClick: () => onCancel(run) },
            t('cancel'),
          ),
          h(
            'button',
            { type: 'button', style: styles.btnDanger, disabled: busy || !canDispose, onClick: () => onDispose(run) },
            t('dispose'),
          ),
        ),
      );
    }

    function BatchGroup({ batch, t, busy, expanded, onToggle, onCancel, onDispose, onCancelRun, onDisposeRun }) {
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
          h(
            'button',
            { type: 'button', style: styles.btnSecondary, disabled: busy || !hasActive, onClick: () => onCancel(batch) },
            t('cancelBatch'),
          ),
          h(
            'button',
            { type: 'button', style: styles.btnDanger, disabled: busy || !hasDisposable, onClick: () => onDispose(batch) },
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
                  h(RunRow, { key: run.runId, run, t, busy, onCancel: onCancelRun, onDispose: onDisposeRun }),
                ),
          ),
      );
    }

    function SwarmObservatoryPage({ t }) {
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
        } catch (err) {
          setError(errorMessage(err));
        } finally {
          if (!silent) setLoading(false);
        }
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
        if (res.lanes) setStatus((prev) => (prev ? { ...prev, lanes: res.lanes } : prev));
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

      if (loading && !status) {
        return h('div', { style: styles.root }, h('span', { style: styles.muted }, t('loading')));
      }

      if (!status) {
        return h(
          'div',
          { style: styles.root },
          h('h3', { style: styles.title }, t('title')),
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
      const totals = status.totals || {};
      const mcpJson = buildMcpJson(status.socketPath);

      return h(
        'div',
        { style: styles.root, 'data-dsh-swarm-observatory': '', 'aria-busy': busy ? 'true' : 'false' },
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
              h('h3', { style: styles.title }, t('title')),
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
                  style: styles.btnSecondary,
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
              { type: 'button', style: styles.btnPrimary, disabled: busy, onClick: () => void handleSaveLimits() },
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
                style: styles.btnDanger,
                disabled: busy || activeRuns === 0,
                onClick: () => void requestCancel({ all: true }, t('confirmCancelAll')),
              },
              t('cancelAll'),
            ),
            h(
              'button',
              {
                type: 'button',
                style: styles.btnDanger,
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
            h('span', { style: styles.muted }, t('liveSummary', { batches: batches.length, standalone: standalone.length })),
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
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            {
              name: 'plugins.bundle.config',
              key: 'dsh-swarm-plugin',
              locale: 'dshSwarm',
            },
            ({ t }) => h(SwarmObservatoryPage, { t }),
          ),
        );
      },
    };
  },
});
