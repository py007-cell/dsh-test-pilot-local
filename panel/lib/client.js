window.__ModuleLoader__.load({
  id: 'dsh-test-pilot-panel',
  factory: (require) => {
    const module = { exports: {} };
    const React = require('react');
    const h = React.createElement;

    const NS = 'dsh-test-pilot-panel';
    const PANEL_ID = 'dsh-test-pilot-panel';
    const VERSION = '0.1.3';
    const ROUTE = '/api/dsh-test-pilot-panel/config';
    const ALT_ROUTE = '/api/dsh-test-pilot-panel/settings';
    const CONTROL_ROUTE = '/api/dsh-test-pilot/status?sessionId=diagnostic-probe';
    const RUNNERS = ['auto', 'npm', 'pytest', 'jest', 'vitest', 'go', 'rust', 'tap', 'tsc', 'deno'];

    const TEXT = {
      zh: {
        title: 'Test Pilot 设置',
        lead: '保存后会写进 profile 的 cordis.patch.yml，几秒内自动生效，不需要重启。',
        enabled: '自动运行测试',
        enabledHelp: '关掉之后，改完文件不会再自动跑测试。',
        runScope: '自动运行范围',
        scopeAuto: 'auto — 安全时只跑相关测试',
        scopeFull: 'full — 每次跑完整套件',
        runner: '默认运行器',
        command: '默认命令',
        commandHelp: '必须是「程序 + 参数」，路径用正斜杠 /；不能出现管道、重定向、&& 之类。',
        cwd: '默认工作区目录',
        cwdHelp: '测试在哪个目录里跑，填项目的绝对路径。',
        timeout: '超时（毫秒）',
        save: '保存',
        saving: '保存中…',
        saved: '已保存，几秒内生效。',
        failed: '保存失败：',
        loadFailed: '读取配置失败：',
        loading: '正在读取配置…',
        file: '配置文件：',
        retry: '重试',
        diag: '诊断信息（把这个发给我）',
      },
      en: {
        title: 'Test Pilot settings',
        lead: 'Saves into the profile cordis.patch.yml; takes effect within seconds.',
        enabled: 'Run tests automatically',
        enabledHelp: 'When off, file changes no longer trigger test runs.',
        runScope: 'Automatic run scope',
        scopeAuto: 'auto — related tests when safe',
        scopeFull: 'full — always the full suite',
        runner: 'Default runner',
        command: 'Default command',
        commandHelp: 'Executable plus arguments only; forward slashes; no pipes or redirects.',
        cwd: 'Default workspace directory',
        cwdHelp: 'Directory the tests run in; an absolute path.',
        timeout: 'Timeout (ms)',
        save: 'Save',
        saving: 'Saving…',
        saved: 'Saved.',
        failed: 'Save failed: ',
        loadFailed: 'Could not read settings: ',
        loading: 'Loading…',
        file: 'Config file: ',
        retry: 'Retry',
        diag: 'Diagnostics (send these to me)',
      },
    };

    const styles = {
      wrap: { padding: '18px 20px', maxWidth: '760px', display: 'flex', flexDirection: 'column', gap: '14px', font: 'inherit' },
      title: { fontSize: '18px', fontWeight: 600, margin: 0 },
      lead: { margin: 0, opacity: 0.7, fontSize: '13px', lineHeight: 1.5 },
      field: { display: 'flex', flexDirection: 'column', gap: '6px' },
      label: { fontSize: '13px', fontWeight: 500 },
      help: { fontSize: '12px', opacity: 0.6, lineHeight: 1.4 },
      input: { width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: '8px', border: '1px solid rgba(127,127,127,0.35)', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: '13px' },
      row: { display: 'flex', alignItems: 'center', gap: '8px' },
      button: { alignSelf: 'flex-start', padding: '8px 18px', borderRadius: '8px', border: '1px solid rgba(127,127,127,0.35)', background: 'rgba(127,127,127,0.12)', color: 'inherit', font: 'inherit', fontSize: '13px', cursor: 'pointer' },
      ok: { fontSize: '13px', color: '#2f9e44' },
      err: { fontSize: '13px', color: '#e03131', whiteSpace: 'pre-wrap' },
      meta: { fontSize: '12px', opacity: 0.55, wordBreak: 'break-all' },
      pre: { fontSize: '11px', lineHeight: 1.45, padding: '10px', borderRadius: '8px', background: 'rgba(127,127,127,0.1)', whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0 },
    };

    async function readJson(url) {
      try {
        const response = await fetch(url, {
          credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' },
        });
        const text = await response.text();
        let json = null;
        try { json = JSON.parse(text); } catch { void 0; }
        return {
          url, status: response.status,
          type: response.headers.get('content-type') || '',
          bytes: text.length,
          json,
          body: json ? undefined : text.slice(0, 240),
        };
      } catch (error) {
        return { url, error: String(error && error.message ? error.message : error) };
      }
    }

    function Field(props) {
      return h('label', { style: styles.field },
        h('span', { style: styles.label }, props.label),
        props.control,
        props.help ? h('span', { style: styles.help }, props.help) : null);
    }

    function Panel(props) {
      const t = (TEXT[props.language] || TEXT.zh);
      const [form, setForm] = React.useState(null);
      const [file, setFile] = React.useState('');
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [diag, setDiag] = React.useState(null);

      const load = React.useCallback(async () => {
        setError(''); setNotice('');
        let result = await readJson(ROUTE);
        if (!result.json || result.json.ok !== true) {
          const alt = await readJson(ALT_ROUTE);
          const control = await readJson(CONTROL_ROUTE);
          setDiag({ primary: result, alternate: alt, control });
          if (alt.json && alt.json.ok === true) {
            result = alt;
          } else {
            setError((t.loadFailed) + describe(result));
            return;
          }
        }
        if (!result.json || result.json.ok !== true) {
          setError((t.loadFailed) + describe(result));
          return;
        }
        setForm(result.json.values);
        setFile(String(result.json.file || ''));
        setDiag(null);
      }, [t]);

      React.useEffect(() => { void load(); }, [load]);

      const update = (key, value) => setForm((current) => ({ ...(current || {}), [key]: value }));

      const save = async () => {
        if (!form) return;
        setBusy(true); setNotice(''); setError('');
        try {
          const query = new URLSearchParams({
            save: '1',
            enabled: form.enabled === false ? 'false' : 'true',
            runScope: form.runScope === 'full' ? 'full' : 'auto',
            runner: String(form.runner || 'npm'),
            command: String(form.command || ''),
            cwd: String(form.cwd || ''),
            timeoutMs: String(form.timeoutMs || 120000),
          });
          const base = file && diag ? ALT_ROUTE : ROUTE;
          const result = await readJson(base + '?' + query.toString());
          if (!result.json || result.json.ok !== true) {
            setDiag({ save: result });
            setError((t.failed) + describe(result));
            return;
          }
          setForm(result.json.values);
          if (typeof result.json.file === 'string') setFile(result.json.file);
          setNotice(t.saved);
        } finally {
          setBusy(false);
        }
      };

      const header = h('div', { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '12px' } },
        h('h2', { style: styles.title }, t.title),
        h('span', { style: styles.meta }, 'v' + VERSION));

      if (!form) {
        return h('div', { style: styles.wrap },
          header,
          error ? h('div', { style: styles.err }, error) : h('div', { style: styles.lead }, t.loading),
          diag ? h('div', null,
            h('div', { style: styles.label }, t.diag),
            h('pre', { style: styles.pre }, JSON.stringify(diag, null, 2))) : null,
          h('button', { type: 'button', style: styles.button, onClick: () => { void load(); } }, t.retry));
      }

      return h('div', { style: styles.wrap },
        header,
        h('p', { style: styles.lead }, t.lead),
        h(Field, {
          label: t.enabled, help: t.enabledHelp,
          control: h('span', { style: styles.row },
            h('input', {
              type: 'checkbox', checked: form.enabled !== false,
              onChange: (event) => update('enabled', event.target.checked),
            }),
            h('span', { style: styles.help }, form.enabled === false ? 'off' : 'on')),
        }),
        h(Field, {
          label: t.runScope,
          control: h('select', {
            style: styles.input, value: form.runScope === 'full' ? 'full' : 'auto',
            onChange: (event) => update('runScope', event.target.value),
          },
          h('option', { value: 'auto' }, t.scopeAuto),
          h('option', { value: 'full' }, t.scopeFull)),
        }),
        h(Field, {
          label: t.runner,
          control: h('select', {
            style: styles.input, value: RUNNERS.includes(form.runner) ? form.runner : 'npm',
            onChange: (event) => update('runner', event.target.value),
          }, ...RUNNERS.map((value) => h('option', { key: value, value }, value))),
        }),
        h(Field, {
          label: t.command, help: t.commandHelp,
          control: h('input', {
            type: 'text', style: styles.input, value: String(form.command || ''), spellCheck: false,
            onChange: (event) => update('command', event.target.value),
          }),
        }),
        h(Field, {
          label: t.cwd, help: t.cwdHelp,
          control: h('input', {
            type: 'text', style: styles.input, value: String(form.cwd || ''), spellCheck: false,
            onChange: (event) => update('cwd', event.target.value),
          }),
        }),
        h(Field, {
          label: t.timeout,
          control: h('input', {
            type: 'number', style: styles.input, value: String(form.timeoutMs || 120000),
            onChange: (event) => update('timeoutMs', event.target.value),
          }),
        }),
        h('button', { type: 'button', style: styles.button, disabled: busy, onClick: () => { void save(); } },
          busy ? t.saving : t.save),
        notice ? h('div', { style: styles.ok }, notice) : null,
        error ? h('div', { style: styles.err }, error) : null,
        file ? h('div', { style: styles.meta }, t.file + file) : null,
        diag ? h('pre', { style: styles.pre }, JSON.stringify(diag, null, 2)) : null);
    }

    function describe(result) {
      if (!result) return 'no response';
      if (result.error) return result.error;
      if (result.json && result.json.error) return String(result.json.error);
      return 'HTTP ' + result.status + (result.bytes ? ' / ' + result.bytes + ' bytes / ' + (result.body || '').slice(0, 120) : ' / empty body');
    }

    function PanelIcon() {
      return h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M4 6h16M4 12h10M4 18h7' }),
        h('path', { d: 'M17 15l3 3 3-3' }),
        h('path', { d: 'M20 18v-6' }));
    }

    function registerLocale(ctx) {
      try { return ctx.locale.register(NS, TEXT) || (() => {}); } catch { return () => {}; }
    }

    function apply(ctx) {
      if (typeof ctx.effect === 'function') ctx.effect(() => registerLocale(ctx), 'dsh-test-pilot-panel: locale');
      else registerLocale(ctx);

      try {
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: PANEL_ID, locale: NS, inject: () => ({ ctx }),
        }, (props) => h(Panel, { language: props.language || 'zh' })));
      } catch { void 0; }

      try {
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: PANEL_ID, order: 12, label: () => 'Test Pilot', locale: NS,
        }, PanelIcon));
      } catch { void 0; }
    }

    module.exports = { apply, inject: ['slots', 'locale'] };
    return module.exports;
  },
});
