window.__ModuleLoader__.load({
  id: 'dsh-moments-agent',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const id = 'dsh-moments';
    const service = '/moments-panel/service';

    function Panel() {
      const [state, setState] = React.useState({ phase: 'checking' });
      const [attempt, setAttempt] = React.useState(null);
      React.useEffect(() => {
        const controller = new AbortController();
        let timer;
        let transientFailures = 0;
        async function read(startKey) {
          const headers = {};
          if (location.protocol === 'dsh-app:') headers['X-DSH-Moments-Desktop'] = '1';
          if (startKey) {
            headers['X-DSH-Moments'] = startKey;
            if (attempt?.mode === 'full') headers['X-DSH-Start-Executor'] = '1';
            if (attempt?.mode === 'manage') headers['X-DSH-Management-Only'] = '1';
          }
          const response = await fetch(service, {
            method: startKey ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
            headers, signal: controller.signal,
          });
          if (!(response.headers.get('Content-Type') || '').includes('application/json')) {
            throw new Error('DSH 尚未加载朋友圈服务，请在插件管理中重载插件。');
          }
          const data = await response.json();
          if (!response.ok) {
            const error = new Error(data.message || '朋友圈服务不可用');
            error.transient = data.transient === true;
            throw error;
          }
          return data;
        }
        async function check(initial) {
          try {
            let result = await read(false);
            if (!result.ready && initial && (attempt?.mode || result.starting)) {
              setState({ phase: 'starting' });
              result = await read(result.startKey);
            }
            if (controller.signal.aborted) return;
            transientFailures = 0;
            setState({ phase: result.ready ? 'ready' : 'offline', executor: result.executor });
            if (result.ready) timer = setTimeout(() => check(false), 15000);
          } catch (error) {
            if (controller.signal.aborted) return;
            // Keep the draft iframe mounted during a slow response. Only retry reads.
            if ((error.transient || error instanceof TypeError) && transientFailures++ < 6) {
              timer = setTimeout(() => check(false), 3000);
              return;
            }
            setState({ phase: 'failed', message: error.message });
          }
        }
        check(true);
        return () => { controller.abort(); clearTimeout(timer); };
      }, [attempt]);
      if (state.phase === 'ready') {
        const host = location.protocol === 'dsh-app:' ? '127.0.0.1' : location.hostname;
        const url = new URL('http://' + host + ':18770/?dsh=1');
        return h('iframe', { title: '朋友圈管理', src: url.href,
          style: { display: 'block', width: '100%', height: '100%', minHeight: 0, flex: '1 1 auto', border: 0 } });
      }
      const waiting = state.phase === 'checking' || state.phase === 'starting';
      const message = { checking: '正在连接朋友圈…', starting: '正在启动本地服务，请留意 Windows 启动确认。',
        offline: state.executor ? '打开朋友圈需要启动本机桌面执行器。' : '桌面连接已关闭。可先启动执行器，再到设置中验证并启用连接。',
        failed: state.message }[state.phase];
      return h('section', { style: { padding: 24 } }, h('h2', null, '朋友圈'),
        h('p', { role: 'status' }, message), waiting ? null :
          h(React.Fragment, null,
            h('button', { type: 'button', onClick: () => setAttempt({ mode: 'full' }) },
              state.phase === 'failed' ? '重试连接' : '打开朋友圈'),
            h('button', { type: 'button', style: { marginLeft: 8 },
              onClick: () => setAttempt({ mode: 'manage' }) }, '仅打开管理页面')));
    }

    function Icon({ size = 18 }) {
      return h('span', { 'aria-hidden': true, style: { fontSize: size, lineHeight: 1 } }, '◎');
    }

    return { name: 'dsh-moments-agent', inject: ['slots'], apply(ctx) {
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id, order: 50, label: () => '朋友圈',
      }, Icon));
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: id }, Panel));
    } };
  },
});
