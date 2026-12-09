import Schema from '@deepseek-ai/schemastery';
import { randomUUID } from 'node:crypto';
import { formatRunReport, normalizeRunResult } from './result.js';
import { runTestCommand } from './runner.js';
import { resolveWorkspaceTestConfig } from './workspace-config.js';
import { createPilotState, eventKey } from './state.js';
import { planChangedTests } from './changed-tests.js';
import { createTurnChangeTracker } from './turn-changes.js';
import { sessionCwd, sessionId } from './workspace.js';
import { createRunPersistence, workspaceStorageKey } from './persistence.js';
import { shouldNotifyTransition } from './notification-policy.js';
import { STATUS_ENDPOINT_PATH, createSessionWorkspaceResolver, createStatusHandler } from './status.js';
import { appendChatReport, appendDecisionContext, mutationPathForExecution, outcomeIsCompleted } from './host-events.js';
import { registerTools } from './agent-tools.js';

export const name = '@goodandready/dsh-test-pilot';
export const inject = ['tools', 'subprocess', 'settings', 'fs', 'connection', 'sessionController', 'workspaceChanges'];
export const NS = 'dsh-test-pilot';

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).description('Run tests automatically after a completed turn.').volatile(),
  showHeaderIndicator: Schema.boolean().default(true).description('Show test status indicator in the conversation header.').volatile(),
  runner: Schema.string().default('auto').description('Runner adapter or auto-detect.').volatile(),
  command: Schema.string().default('').description('Optional executable and arguments; shell syntax is rejected.').volatile(),
  workspaceRules: Schema.array(Schema.object({
    path: Schema.string().default('').description('Absolute workspace path or parent path for this rule.'),
    enabled: Schema.boolean().default(true),
    runner: Schema.string().default('auto'),
    command: Schema.string().default(''),
    allowNetworkFetch: Schema.boolean().default(false),
  })).default([]).volatile(),
  cwd: Schema.string().default('').description('Workspace directory; empty uses the session workspace.').volatile(),
  runScope: Schema.string().default('auto').description('Use related tests when safe, or run the full suite after changes.').volatile(),
  timeoutMs: Schema.number().default(120000).description('Maximum test runtime in milliseconds.').volatile(),
  maxOutputBytes: Schema.number().default(200000).description('Per-stream in-memory output limit.').volatile(),
});

function currentValue(value) {
  return value && typeof value.get === 'function' ? value.get() : value;
}

function liveConfig(value) {
  const input = value && typeof value === 'object' ? value : {};
  return {
    enabled: currentValue(input.enabled) !== false && String(currentValue(input.enabled)) !== 'false',
    showHeaderIndicator: currentValue(input.showHeaderIndicator) !== false && String(currentValue(input.showHeaderIndicator)) !== 'false',
    runner: String(currentValue(input.runner) || 'auto').toLowerCase(),
    command: String(currentValue(input.command) || ''),
    workspaceRules: Array.isArray(currentValue(input.workspaceRules)) ? currentValue(input.workspaceRules) : [],
    cwd: String(currentValue(input.cwd) || ''),
    runScope: currentValue(input.runScope) === 'full' ? 'full' : 'auto',
    timeoutMs: Number(currentValue(input.timeoutMs)) > 0 ? Number(currentValue(input.timeoutMs)) : 120000,
    maxOutputBytes: Number(currentValue(input.maxOutputBytes)) > 0 ? Number(currentValue(input.maxOutputBytes)) : 200000,
  };
}


export function apply(ctx, config = {}, dependencies = {}) {
  let settingsSvc = null;
  const readLive = () => {
    const row = settingsSvc?.describe?.()?.find?.((r) => r?.ns === NS || r?.ns === 'dsh-test-pilot' || r?.id === NS || r?.id === 'dsh-test-pilot');
    return liveConfig(row?.value ?? config);
  };
  let getConfig = readLive;
  const state = createPilotState();
  const persistence = createRunPersistence({
    ...(dependencies.persistenceFilePath ? { filePath: dependencies.persistenceFilePath } : {}),
    onError: (error) => {
      try { ctx.logger?.warn?.('dsh-test-pilot: persistent state is unavailable', error); } catch (logError) { void logError; }
    },
  });
  const workspaceOutcomes = new Map();
  state.ready = persistence.ready.then((records) => {
    state.restore(records);
    for (const record of records) {
      if (record.workspaceKey) workspaceOutcomes.set(record.workspaceKey, record);
    }
  });
  const turnChanges = createTurnChangeTracker(ctx);
  const currentTurnKeys = new Map();
  const turnRecords = new Map();
  const workspaceChains = new Map();
  let implicitTurnCounter = 0;
  if (typeof ctx.inject === 'function') {
    let configured = false;
    try {
      ctx.inject(['settings'], (sctx) => {
        settingsSvc = sctx?.settings ?? sctx?.get?.('settings') ?? null;
        const settings = settingsSvc;
        if (typeof settings?.configure !== 'function') return;
        const configure = () => {
          if (configured) return;
          configured = true;
          try {
            return settings.configure({ auto: false }, ctx.fiber);
          } catch (error) {
            void error;
          }
        };
        if (typeof ctx.effect === 'function') ctx.effect(configure, 'dsh-test-pilot: native settings page policy');
        else configure();
      });
    } catch (error) { void error; }
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      const onChange = () => { getConfig = readLive; };
      ctx.on?.('loader/volatile-update', onChange);
      ctx.on?.('settings/document-updated', onChange);
      return () => {
        ctx.off?.('loader/volatile-update', onChange);
        ctx.off?.('settings/document-updated', onChange);
      };
    }, 'dsh-test-pilot: settings change');
  } else if (typeof ctx.on === 'function') {
    const onChange = () => { getConfig = readLive; };
    ctx.on('loader/volatile-update', onChange);
    ctx.on('settings/document-updated', onChange);
  }
  if (ctx.connection?.fetch?.register && ctx.sessionController?.list) {
    const resolveSessionWorkspace = createSessionWorkspaceResolver(ctx.sessionController);
    const statusHandler = createStatusHandler({
      resolveSessionWorkspace,
      state,
      fs: ctx.fs,
      getConfig: () => getConfig(),
    });
    const registerStatusRoute = () => ctx.connection.fetch.register({
      path: STATUS_ENDPOINT_PATH,
      methods: ['GET'],
      // Local fix: 'none' leaves the response body unreadable on the web client,
      // so the status chip always shows "no recent test results". Buffering the
      // request body keeps the same handler while letting the body reach the client.
      requestBody: 'buffered',
      fetch: statusHandler,
    });
    try {
      if (typeof ctx.effect === 'function') ctx.effect(registerStatusRoute, 'dsh-test-pilot: session status endpoint');
      else registerStatusRoute();
    } catch {
      try { ctx.logger?.warn?.('dsh-test-pilot: session status endpoint is unavailable'); } catch (logError) { void logError; }
    }
  }
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['systemPrompt'], (pctx) => {
        const prompt = pctx?.systemPrompt;
        if (typeof prompt?.section !== 'function' || typeof prompt.getSectionOrder !== 'function') return;
        prompt.section({
          name: 'test-pilot:completion-check',
          order: prompt.getSectionOrder('TOOL_EDIT') + 10,
          text: 'After changing files, do not claim completion until Test Pilot reports a run that covers the latest changes. If no fresh result is available, call test_pilot_run and inspect its report. 修改文件后，只有 Test Pilot 报告覆盖最新修改时才能宣告完成。如果没有最新结果，请调用 test_pilot_run 并检查报告。',
        });
      });
    } catch (error) { void error; }
  }
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['workspaceChanges'], (wctx) => turnChanges.setWorkspaceChanges(wctx?.workspaceChanges));
    } catch (error) { void error; }
  }

  const finishRun = async (cwd, key, result) => {
    const finished = state.finish(key, result);
    const workspaceKey = workspaceStorageKey(cwd);
    let previous = workspaceOutcomes.get(workspaceKey) || null;
    if (finished.status !== 'no-tests') {
      try {
        const outcome = await persistence.recordResultAndGetPrevious(cwd, finished);
        if (outcome.available) previous = outcome.previous;
      } catch (error) {
        try { ctx.logger?.warn?.('dsh-test-pilot: could not save completed run state', error); } catch (logError) { void logError; }
      }
      workspaceOutcomes.set(workspaceKey, finished);
    }
    return {
      finished,
      shouldNotifyChat: finished.status !== 'no-tests' && shouldNotifyTransition(previous, finished, cwd),
    };
  };

  const runNow = async (cwdOverride = '', event = null, session = null) => {
    await state.ready;
    const cfg = getConfig();
    const cwd = sessionCwd(session, event, cwdOverride || cfg.cwd);
    return enqueueWorkspaceRun(cwd, async () => {
      const testConfig = await resolveWorkspaceTestConfig(ctx.fs, cwd, cfg);
      if (!testConfig?.enabled || !testConfig.runner) {
        return normalizeRunResult({
          status: 'no-tests', runner: 'unknown', command: '', cwd,
          output: 'No supported test runner was detected for this workspace.',
          testScope: { kind: 'none', source: 'manual', changedFiles: [], paths: [], reason: 'No supported test runner was detected.' },
          correlationId: randomUUID(),
          commandSource: testConfig?.source || 'unknown',
        });
      }
      const id = randomUUID();
      const testScope = {
        kind: 'full', source: 'manual', changedFiles: [], paths: [],
        reason: 'Manual runs always execute the full configured test command.',
      };
      state.start(id, {
        runner: testConfig.runner, command: testConfig.command, cwd, testScope, correlationId: id,
      });
      const result = await runTestCommand({
        subprocess: ctx.subprocess, cwd, runner: testConfig.runner, command: testConfig.command,
        timeoutMs: cfg.timeoutMs, maxOutputBytes: cfg.maxOutputBytes, correlationId: id,
      }).catch((error) => ({
        status: 'error', runner: testConfig.runner, command: testConfig.command, cwd,
        output: error?.message || String(error), correlationId: id,
      }));
      return (await finishRun(cwd, id, normalizeRunResult({ ...result, testScope, commandSource: testConfig.source }))).finished;
    });
  };
  const enqueueWorkspaceRun = (cwd, task) => {
    const workspaceKey = String(cwd || '');
    const previous = workspaceChains.get(workspaceKey) || Promise.resolve();
    const current = previous.then(task, task);
    workspaceChains.set(workspaceKey, current);
    const cleanup = () => {
      if (workspaceChains.get(workspaceKey) === current) workspaceChains.delete(workspaceKey);
    };
    current.then(cleanup, cleanup);
    return current;
  };

  const emitReport = (session, event, result, key, append = true) => {
    const report = {
      source: name,
      sessionId: sessionId(session, event),
      correlationId: key,
      text: formatRunReport(result),
      result: normalizeRunResult(result),
    };
    // Primary test-pilot report event.
    try { ctx.emit?.('test-pilot/report', session, report); } catch (emitError) { void emitError; }
    // Backward-compatibility alias shim: emitted under the full package namespace
    // for legacy consumers that listen to 'dsh-test-pilot/report'.
    try { ctx.emit?.('dsh-test-pilot/report', session, report); } catch (emitError) { void emitError; }
    if (append) appendChatReport(session, event, result, name);
  };

  function clearRecordSignal(record) {
    if (record.signal && record.signalAbort) {
      try { record.signal.removeEventListener('abort', record.signalAbort); } catch (removeError) { void removeError; }
    }
    record.signal = null;
    record.signalAbort = null;
  }

  function cancelRecord(record, cancelled = true) {
    if (!record) return;
    if (record.timer) clearTimeout(record.timer);
    record.timer = null;
    if (record.controller) {
      try { record.controller.abort(); } catch (abortError) { void abortError; }
      record.controller = null;
    }
    clearRecordSignal(record);
    if (cancelled) record.cancelled = true;
  }

  function createTurnRecord(session, event, key) {
    const cfg = getConfig();
    const record = {
      key,
      sessionId: sessionId(session, event),
      session,
      event,
      cwd: sessionCwd(session, event, cfg.cwd),
      paths: new Set(),
      summary: null,
      overflow: false,
      generation: 0,
      launchedGeneration: 0,
      completedGeneration: 0,
      reportedGeneration: 0,
      timer: null,
      controller: null,
      signal: null,
      signalAbort: null,
      latestResult: null,
      shouldNotifyChat: false,
      contextDeliveredGeneration: 0,
      ended: false,
      cancelled: false,
    };
    turnRecords.set(key, record);
    while (turnRecords.size > 512) {
      const oldestKey = turnRecords.keys().next().value;
      const oldest = turnRecords.get(oldestKey);
      cancelRecord(oldest);
      turnRecords.delete(oldestKey);
      if (oldest && currentTurnKeys.get(oldest.sessionId) === oldestKey) currentTurnKeys.delete(oldest.sessionId);
    }
    return record;
  }

  function beginTurn(session, event) {
    const sid = sessionId(session, event);
    const key = eventKey(session, event);
    const previousKey = currentTurnKeys.get(sid);
    if (previousKey && previousKey !== key) {
      cancelRecord(turnRecords.get(previousKey));
      turnRecords.delete(previousKey);
    }
    const record = turnRecords.get(key) || createTurnRecord(session, event, key);
    record.session = session;
    record.event = event;
    record.ended = false;
    record.cancelled = false;
    currentTurnKeys.set(sid, key);
    return record;
  }

  function getTurnRecord(session, event = null) {
    const sid = sessionId(session, event);
    let key = currentTurnKeys.get(sid);
    if (!key) {
      key = event ? eventKey(session, event) : sid + ':implicit:' + (++implicitTurnCounter);
      currentTurnKeys.set(sid, key);
    }
    let record = turnRecords.get(key);
    if (!record) record = createTurnRecord(session, event, key);
    if (session) record.session = session;
    if (event) record.event = event;
    return record;
  }

  const MAX_RECORD_PATHS = 1000;
  function addSnapshotPath(record, path) {
    if (typeof path !== 'string' || !path.trim() || path.length > 4096 || path.includes(String.fromCharCode(0))) {
      if (!record.overflow) record.generation += 1;
      record.overflow = true;
      return;
    }
    if (record.paths.size >= MAX_RECORD_PATHS) {
      if (!record.overflow) record.generation += 1;
      record.overflow = true;
      return;
    }
    if (!record.paths.has(path)) {
      record.paths.add(path);
      record.generation += 1;
    }
  }

  function mergeTurnChanges(record, changes) {
    if (changes?.summary && Array.isArray(changes.summary.files)) {
      const previousSummary = record.summary;
      record.summary = changes.summary;
      for (const file of changes.summary.files) addSnapshotPath(record, file?.path);
      const total = changes.summary.total;
      const complete = changes.summary.truncated !== true
        && typeof total === 'number' && Number.isSafeInteger(total)
        && total === changes.summary.files.length
        && changes.summary.files.every((file) => typeof file?.path === 'string' && file.path.length > 0);
      if (!complete && record.launchedGeneration >= record.generation) record.generation += 1;
      if (previousSummary && previousSummary !== changes.summary && !complete
        && record.launchedGeneration >= record.generation) record.generation += 1;
    } else {
      for (const path of changes?.writePaths || []) addSnapshotPath(record, path);
    }
    if (changes?.overflow && !record.overflow) {
      record.overflow = true;
      record.generation += 1;
    }
  }

  function bindRecordSignal(record, signal) {
    clearRecordSignal(record);
    if (!signal || typeof signal.addEventListener !== 'function') return;
    record.signal = signal;
    record.signalAbort = () => {
      record.cancelled = true;
      if (record.timer) clearTimeout(record.timer);
      record.timer = null;
      if (record.controller) {
        try { record.controller.abort(signal.reason); } catch (abortError) { void abortError; }
        record.controller = null;
      }
    };
    if (signal.aborted) record.signalAbort();
    else signal.addEventListener('abort', record.signalAbort, { once: true });
  }

  function scheduleAutomaticRun(record, delayMs = 2000) {
    if (record.cancelled || !record.generation) return;
    if (record.timer) clearTimeout(record.timer);
    record.timer = setTimeout(() => {
      record.timer = null;
      void startAutomaticRun(record);
    }, delayMs);
  }

  async function startAutomaticRun(record) {
    const generation = record.generation;
    if (!generation || generation <= record.launchedGeneration || record.cancelled) return;
    await state.ready;
    if (generation !== record.generation || record.cancelled) return;
    const cfg = getConfig();
    if (!cfg.enabled) return;
    record.launchedGeneration = generation;
    const runId = randomUUID();
    const controller = new AbortController();
    record.controller = controller;
    const linkedSignal = record.signal;
    const cwd = record.cwd;
    const info = {
      runner: 'unknown', command: '', cwd, runId, correlationId: record.key,
    };
    const superseded = () => controller.signal.aborted || record.generation !== generation;

    const finish = async (result, testScope, publish = true) => {
      if (superseded()) {
        state.finish(runId, {
          ...info, status: 'no-tests', runId,
          output: 'Superseded by newer file changes or turn cancellation.',
          testScope: { kind: 'none', source: 'automatic', changedFiles: [], paths: [], reason: 'The run was superseded.' },
        });
        if (record.controller === controller) {
          record.controller = null;
          if (record.signal === linkedSignal) clearRecordSignal(record);
        }
        return;
      }
      const completion = await finishRun(cwd, runId, {
        ...info, ...result, runId, testScope, correlationId: record.key,
      });
      const finished = completion.finished;
      if (superseded()) return;
      record.completedGeneration = generation;
      if (record.controller === controller) {
        record.controller = null;
        if (record.signal === linkedSignal) clearRecordSignal(record);
      }
      if (!publish || finished.status === 'no-tests') return;
      record.latestResult = finished;
      record.shouldNotifyChat = completion.shouldNotifyChat;
      emitReport(record.session, record.event, finished, runId, false);
      if (record.ended && record.shouldNotifyChat && record.reportedGeneration < generation) {
        appendChatReport(record.session, record.event, finished, name);
        record.reportedGeneration = generation;
      }
    };

    try {
      const testConfig = await resolveWorkspaceTestConfig(ctx.fs, cwd, cfg);
      if (superseded()) { await finish({}, null, false); return; }
      if (!testConfig?.enabled || !testConfig.runner) {
        await finish({
          status: 'no-tests', runner: 'unknown', command: '',
          output: 'No supported test runner is configured for this workspace.',
          commandSource: testConfig?.source || 'unknown',
        }, { kind: 'none', source: 'automatic', changedFiles: [], paths: [], reason: 'No supported test runner was configured.' }, false);
        return;
      }
      if (!testConfig.autoRunAllowed) {
        await finish({
          status: 'no-tests', runner: testConfig.runner, command: testConfig.command,
          output: 'Automatic test execution is disabled for auto-detected test command (' + testConfig.source + '). Add a workspace rule to confirm automatic test runs.',
          commandSource: testConfig.source,
        }, { kind: 'none', source: testConfig.source, changedFiles: [], paths: [], reason: 'Automatic test execution requires an explicit workspace rule for auto-detected commands.' }, false);
        return;
      }
      info.runner = testConfig.runner;
      info.command = testConfig.command;
      info.commandSource = testConfig.source;
      const selection = cfg.runScope === 'full'
        ? {
          kind: 'full', source: 'automatic', changedFiles: [], paths: [],
          reason: 'Full-suite scope was selected in settings.',
        }
        : await planChangedTests({
          summary: record.summary,
          writePaths: [...record.paths],
          overflow: record.overflow,
          cwd,
          runner: testConfig.runner,
          command: testConfig.command,
          fs: ctx.fs,
        });
      if (superseded()) return finish({}, selection, false);
      if (selection.kind === 'none') {
        await finish({ status: 'no-tests', output: selection.reason }, selection, false);
        return;
      }
      const command = selection.command || testConfig.command;
      const args = selection.kind === 'related' ? selection.args : [];
      const runInfo = {
        runner: testConfig.runner, command, cwd, runId,
        correlationId: record.key, testScope: selection,
      };
      state.queue(runId, runInfo);
      emitReport(record.session, record.event, state.get(runId), runId, false);
      const result = await enqueueWorkspaceRun(cwd, async () => {
        if (superseded()) return null;
        emitReport(record.session, record.event, state.start(runId, runInfo), runId, false);
        return runTestCommand({
          subprocess: ctx.subprocess, cwd, runner: testConfig.runner, command, args,
          timeoutMs: cfg.timeoutMs, maxOutputBytes: cfg.maxOutputBytes,
          signal: controller.signal, correlationId: record.key,
        });
      });
      if (!result) return finish({}, selection, false);
      info.runner = testConfig.runner;
      info.command = command;
      await finish(result, selection);
    } catch (error) {
      await finish({
        status: 'error', runner: info.runner, command: info.command, cwd,
        output: error?.message || String(error), correlationId: record.key,
      }, null);
    }
  }

  const onTurnEnd = async (session, event) => {
    if (event?.type !== 'turn/end') return;
    const sid = sessionId(session, event);
    const key = currentTurnKeys.get(sid) || eventKey(session, event);
    const record = turnRecords.get(key) || getTurnRecord(session, event);
    record.session = session;
    record.event = event;
    if (!outcomeIsCompleted(event)) {
      cancelRecord(record);
      currentTurnKeys.delete(sid);
      return;
    }

    record.ended = true;
    const changes = turnChanges.take(session, event);
    mergeTurnChanges(record, changes);
    if (record.generation > record.launchedGeneration && turnChanges.hasWorkspaceChanges() && !changes.summarySeen && !record.overflow) {
      record.overflow = true;
      record.generation += 1;
    }
    if (record.generation > record.launchedGeneration) {
      if (record.timer) clearTimeout(record.timer);
      record.timer = null;
      void startAutomaticRun(record);
    } else if (
      record.latestResult && record.completedGeneration === record.generation
      && record.shouldNotifyChat
      && record.reportedGeneration < record.completedGeneration
    ) {
      appendChatReport(session, event, record.latestResult, name);
      record.reportedGeneration = record.completedGeneration;
    }
    clearRecordSignal(record);
    currentTurnKeys.delete(sid);
  };

  const onSessionEvent = (session, event) => {
    turnChanges.observe(session, event);
    const sid = sessionId(session, event);
    if (event?.type === 'turn/start') {
      beginTurn(session, event);
      return;
    }
    if (event?.type === 'tool/call') {
      const observed = eventKey(session, event);
      const current = currentTurnKeys.get(sid);
      const hasExplicitTurn = event?.turnId != null || event?.data?.turnId != null || event?.data?.turn != null;
      if (!current || (hasExplicitTurn && current !== observed)) beginTurn(session, event);
      const record = turnRecords.get(currentTurnKeys.get(sid));
      if (record) {
        record.session = session;
        record.event = event;
      }
      return;
    }
    if (event?.type === 'turn/end') return onTurnEnd(session, event);
    if (event?.type === 'workspace/changes') {
      const record = turnRecords.get(eventKey(session, event));
      if (record?.ended) {
        const changes = turnChanges.take(session, event);
        const previousGeneration = record.generation;
        mergeTurnChanges(record, changes);
        if (record.generation > previousGeneration && record.generation > record.launchedGeneration) {
          if (record.timer) clearTimeout(record.timer);
          record.timer = null;
          void startAutomaticRun(record);
        }
      }
    }
  };

  if (typeof ctx.effect === 'function' && typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('session/event', onSessionEvent), 'dsh-test-pilot: session events');
    ctx.effect(() => () => {
      for (const record of turnRecords.values()) cancelRecord(record);
      turnRecords.clear();
      currentTurnKeys.clear();
    }, 'dsh-test-pilot: cancel automatic test runs');
  } else if (typeof ctx.on === 'function') {
    ctx.on('session/event', onSessionEvent);
  }

  if (typeof ctx.on === 'function') {
    ctx.on('tools/post-execute', async (exec, result, next) => {
      const session = exec?.agent?.session;
      const mutation = mutationPathForExecution(exec);
      if (!exec?.signal?.aborted && mutation && result?.isError !== true && getConfig().enabled) {
        const record = getTurnRecord(session);
        record.cwd = sessionCwd(session, null, getConfig().cwd);
        record.session = session;
        record.cancelled = false;
        record.shouldNotifyChat = false;
        record.generation += 1;
        record.latestResult = null;
        if (record.controller) {
          try { record.controller.abort(); } catch (abortError) { void abortError; }
          record.controller = null;
        }
        const path = mutation.path;
        if (typeof path === 'string' && path.trim() && path.length <= 4096 && !path.includes(String.fromCharCode(0))) {
          record.paths.add(path);
        } else {
          record.overflow = true;
        }
        bindRecordSignal(record, exec.signal);
        scheduleAutomaticRun(record);
      }

      const decision = await next();
      if (exec?.signal?.aborted) return decision;
      const record = session ? turnRecords.get(currentTurnKeys.get(sessionId(session))) : null;
      if (
        record?.latestResult
        && record.completedGeneration === record.generation
        && record.contextDeliveredGeneration < record.completedGeneration
        && record.latestResult.status !== 'no-tests'
      ) {
        const context = {
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text: formatRunReport(record.latestResult) }],
          source: { kind: 'plugin:' + name, form: 'notice', summary: 'test-pilot result' },
        };
        record.contextDeliveredGeneration = record.completedGeneration;
        return appendDecisionContext(decision, context);
      }
      return decision;
    });
  }

  if (ctx.tools && typeof ctx.tools.register === 'function') {
    registerTools(ctx, state, (cwd) => runNow(cwd));
  } else if (typeof ctx.inject === 'function') {
    try { ctx.inject(['tools'], (tctx) => registerTools(tctx, state, (cwd) => runNow(cwd))); } catch (error) { void error; }
  }
  return { state, onTurnEnd, onSessionEvent };
}
