window.__ModuleLoader__.load({
  id: 'dsh-mail',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const React = require('react');
    const h = React.createElement;

    const NS = 'dsh-mail';
    const PANEL_ID = 'dsh-mail';

    function MailPanelIcon() {
      return h(
        'svg',
        {
          width: 18,
          height: 18,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('rect', { x: 2, y: 4, width: 20, height: 16, rx: 2 }),
        h('path', { d: 'm22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7' }),
      );
    }

    async function apiJson(path, options) {
      const res = await fetch(path, options);
      const data = await res.json();
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      return data;
    }

    function formatTime(iso) {
      if (!iso) return '';
      try {
        return new Date(iso).toLocaleString();
      } catch {
        return iso;
      }
    }

    function MailPage() {
      const [status, setStatus] = React.useState(null);
      const [folder, setFolder] = React.useState('inbox');
      const [items, setItems] = React.useState([]);
      const [page, setPage] = React.useState(1);
      const [total, setTotal] = React.useState(0);
      const [totalPages, setTotalPages] = React.useState(1);
      const [query, setQuery] = React.useState('');
      const [searchMode, setSearchMode] = React.useState(false);
      const [loading, setLoading] = React.useState(false);
      const [error, setError] = React.useState('');
      const [selected, setSelected] = React.useState(null);
      const [reading, setReading] = React.useState(false);
      const [composing, setComposing] = React.useState(false);
      const [configuring, setConfiguring] = React.useState(false);
      const [cfgEmail, setCfgEmail] = React.useState('');
      const [cfgPassword, setCfgPassword] = React.useState('');
      const [cfgPop3Host, setCfgPop3Host] = React.useState('pophz.qiye.163.com');
      const [cfgPop3Port, setCfgPop3Port] = React.useState('995');
      const [cfgSmtpHost, setCfgSmtpHost] = React.useState('smtphz.qiye.163.com');
      const [cfgSmtpPort, setCfgSmtpPort] = React.useState('465');
      const [savingCfg, setSavingCfg] = React.useState(false);
      const [sendTo, setSendTo] = React.useState('');
      const [sendSubject, setSendSubject] = React.useState('');
      const [sendText, setSendText] = React.useState('');
      const [replyText, setReplyText] = React.useState('');
      const [notice, setNotice] = React.useState('');

      const loadPage = React.useCallback(async (targetPage, refresh = false, targetFolder = folder) => {
        setLoading(true);
        setError('');
        setSearchMode(false);
        try {
          const data = await apiJson(
            `/dsh-mail/api/list?folder=${encodeURIComponent(targetFolder)}&page=${targetPage}&pageSize=20${refresh ? '&refresh=1' : ''}`,
          );
          setItems(data.items || []);
          setPage(data.page || targetPage);
          setTotal(data.total || 0);
          setTotalPages(data.totalPages || 1);
        } catch (err) {
          setError(err.message || String(err));
        } finally {
          setLoading(false);
        }
      }, [folder]);

      React.useEffect(() => {
        apiJson('/dsh-mail/api/status')
          .then((s) => {
            setStatus(s);
            if (s.email) setCfgEmail(s.email);
            if (s.pop3Host) setCfgPop3Host(s.pop3Host);
            if (s.pop3Port) setCfgPop3Port(String(s.pop3Port));
            if (s.smtpHost) setCfgSmtpHost(s.smtpHost);
            if (s.smtpPort) setCfgSmtpPort(String(s.smtpPort));
          })
          .catch(() => {});
        loadPage(1, false);
      }, [loadPage]);

      const handleSearch = async (e) => {
        e.preventDefault();
        if (!query.trim()) {
          loadPage(1, false);
          return;
        }
        setLoading(true);
        setError('');
        setSearchMode(true);
        try {
          const data = await apiJson(
            `/dsh-mail/api/search?query=${encodeURIComponent(query.trim())}&limit=50`,
          );
          setItems(data.items || []);
          setTotal(data.totalMatches || 0);
        } catch (err) {
          setError(err.message || String(err));
        } finally {
          setLoading(false);
        }
      };

      const openMail = async (item) => {
        setReading(true);
        setComposing(false);
        setConfiguring(false);
        setError('');
        setNotice('');
        setReplyText('');
        try {
          const param = item.id
            ? `id=${encodeURIComponent(item.id)}`
            : `uid=${encodeURIComponent(item.uid)}`;
          const data = await apiJson(`/dsh-mail/api/read?${param}`);
          setSelected(data);
        } catch (err) {
          setError(err.message || String(err));
        } finally {
          setReading(false);
        }
      };

      const handleSend = async (e) => {
        e.preventDefault();
        setError('');
        setNotice('');
        try {
          await apiJson('/dsh-mail/api/send', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ to: sendTo, subject: sendSubject, text: sendText }),
          });
          setNotice('邮件已发送');
          setComposing(false);
          setSendTo('');
          setSendSubject('');
          setSendText('');
          loadPage(1, false);
        } catch (err) {
          setError(err.message || String(err));
        }
      };

      const handleReply = async (e) => {
        e.preventDefault();
        if (!selected || !replyText.trim()) return;
        setError('');
        setNotice('');
        try {
          await apiJson('/dsh-mail/api/reply', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ uid: selected.uid, text: replyText }),
          });
          setNotice('回复已发送');
          setReplyText('');
        } catch (err) {
          setError(err.message || String(err));
        }
      };

      const handleSaveConfig = async (e) => {
        e.preventDefault();
        setSavingCfg(true);
        setError('');
        setNotice('');
        try {
          const saved = await apiJson('/dsh-mail/api/config', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              email: cfgEmail,
              password: cfgPassword,
              pop3Host: cfgPop3Host,
              pop3Port: Number(cfgPop3Port) || 995,
              smtpHost: cfgSmtpHost,
              smtpPort: Number(cfgSmtpPort) || 465,
            }),
          });
          setStatus(saved);
          setCfgPassword('');
          setConfiguring(false);
          setNotice('账号与授权码配置已保存');
          loadPage(1, false);
        } catch (err) {
          setError(err.message || String(err));
        } finally {
          setSavingCfg(false);
        }
      };

      const borderStyle = '1px solid var(--border-color, rgba(128,128,128,0.22))';

      return h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            height: '100%',
            width: '100%',
            overflow: 'hidden',
            fontSize: 13,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '10px 14px',
              borderBottom: borderStyle,
              gap: 10,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 10 } },
            h('strong', { style: { fontSize: 15 } }, '邮箱 (dsh-mail)'),
            status?.email
              ? h('span', { style: { opacity: 0.7, fontSize: 12 } }, `${status.email} · 共 ${total} 封`)
              : null,
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 8 } },
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  setConfiguring(true);
                  setComposing(false);
                  setSelected(null);
                  setNotice('');
                  setError('');
                },
                style: { padding: '5px 10px', cursor: 'pointer', borderRadius: 6, border: borderStyle },
              },
              '设置',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  setComposing(true);
                  setConfiguring(false);
                  setSelected(null);
                  setNotice('');
                },
                style: { padding: '5px 10px', cursor: 'pointer', borderRadius: 6, border: borderStyle },
              },
              '写邮件',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => loadPage(page, true),
                disabled: loading,
                style: { padding: '5px 10px', cursor: 'pointer', borderRadius: 6, border: borderStyle },
              },
              loading ? '加载中...' : '刷新',
            ),
          ),
        ),
        error
          ? h('div', { style: { padding: '8px 14px', color: '#ef4444', borderBottom: borderStyle } }, error)
          : null,
        notice
          ? h('div', { style: { padding: '8px 14px', color: '#10b981', borderBottom: borderStyle } }, notice)
          : null,
        h(
          'div',
          { style: { display: 'flex', flex: 1, minHeight: 0 } },
          // Left list pane
          h(
            'div',
            {
              style: {
                width: 340,
                minWidth: 260,
                borderRight: borderStyle,
                display: 'flex',
                flexDirection: 'column',
                minHeight: 0,
              },
            },
            h(
              'div',
              { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', borderBottom: borderStyle } },
              [
                { key: 'inbox', label: '收件箱' },
                { key: 'sent', label: '发件箱' },
              ].map((tab) =>
                h(
                  'button',
                  {
                    key: tab.key,
                    type: 'button',
                    onClick: () => {
                      setFolder(tab.key);
                      setSelected(null);
                      loadPage(1, false, tab.key);
                    },
                    style: {
                      padding: '8px 10px',
                      border: 'none',
                      borderBottom: folder === tab.key ? '2px solid #3b82f6' : '2px solid transparent',
                      background: folder === tab.key ? 'rgba(59, 130, 246, 0.08)' : 'transparent',
                      fontWeight: folder === tab.key ? 600 : 400,
                      color: 'inherit',
                      cursor: 'pointer',
                    },
                  },
                  tab.label,
                ),
              ),
            ),
            h(
              'form',
              {
                onSubmit: handleSearch,
                style: { display: 'flex', padding: 8, gap: 6, borderBottom: borderStyle },
              },
              h('input', {
                value: query,
                onChange: (e) => setQuery(e.target.value),
                placeholder: '搜索主题 / 发件人...',
                style: {
                  flex: 1,
                  padding: '5px 8px',
                  borderRadius: 6,
                  border: borderStyle,
                  background: 'transparent',
                  color: 'inherit',
                },
              }),
              h(
                'button',
                { type: 'submit', style: { padding: '5px 10px', borderRadius: 6, border: borderStyle, cursor: 'pointer' } },
                '搜索',
              ),
            ),
            h(
              'div',
              { style: { flex: 1, overflowY: 'auto' } },
              items.map((item) => {
                const itemKey = item.id || item.uid;
                const isSelected = selected && ((item.id && selected.id === item.id) || (item.uid && selected.uid === item.uid));
                return h(
                  'div',
                  {
                    key: itemKey,
                    onClick: () => openMail(item),
                    style: {
                      padding: '10px 12px',
                      borderBottom: borderStyle,
                      cursor: 'pointer',
                      background: isSelected ? 'rgba(59, 130, 246, 0.12)' : 'transparent',
                    },
                  },
                  h(
                    'div',
                    { style: { fontWeight: 600, marginBottom: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                    item.subject || '(无主题)',
                  ),
                  h(
                    'div',
                    { style: { fontSize: 12, opacity: 0.75, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                    folder === 'sent' ? `收件人：${item.to || ''}` : (item.from || ''),
                  ),
                  h(
                    'div',
                    { style: { fontSize: 11, opacity: 0.55, marginTop: 2 } },
                    `${item.seq ? `#${item.seq} · ` : ''}${formatTime(item.date)}`,
                  ),
                );
              }),
            ),
            !searchMode
              ? h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '8px 10px',
                      borderTop: borderStyle,
                    },
                  },
                  h(
                    'button',
                    {
                      type: 'button',
                      disabled: page <= 1 || loading,
                      onClick: () => loadPage(page - 1, false),
                      style: { padding: '4px 8px', borderRadius: 4, border: borderStyle, cursor: 'pointer' },
                    },
                    '上一页',
                  ),
                  h('span', { style: { fontSize: 12, opacity: 0.75 } }, `${page} / ${totalPages}`),
                  h(
                    'button',
                    {
                      type: 'button',
                      disabled: page >= totalPages || loading,
                      onClick: () => loadPage(page + 1, false),
                      style: { padding: '4px 8px', borderRadius: 4, border: borderStyle, cursor: 'pointer' },
                    },
                    '下一页',
                  ),
                )
              : null,
          ),
          // Right reader / composer pane
          h(
            'div',
            { style: { flex: 1, overflowY: 'auto', padding: 16 } },
            configuring
              ? h(
                  'form',
                  { onSubmit: handleSaveConfig, style: { display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 520 } },
                  h('strong', { style: { fontSize: 15 } }, '邮箱账号与授权码设置'),
                  h('label', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                    h('span', { style: { fontSize: 12, opacity: 0.8 } }, '邮箱账号'),
                    h('input', {
                      required: true,
                      type: 'email',
                      placeholder: 'user@example.com',
                      value: cfgEmail,
                      onChange: (e) => setCfgEmail(e.target.value),
                      style: { padding: '7px 10px', borderRadius: 6, border: borderStyle, background: 'transparent', color: 'inherit' },
                    }),
                  ),
                  h('label', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                    h('span', { style: { fontSize: 12, opacity: 0.8 } }, '客户端授权码'),
                    h('input', {
                      type: 'password',
                      required: !status?.configured,
                      placeholder: status?.configured ? '已配置（留空则保持当前授权码不变）' : '输入客户端授权码',
                      value: cfgPassword,
                      onChange: (e) => setCfgPassword(e.target.value),
                      style: { padding: '7px 10px', borderRadius: 6, border: borderStyle, background: 'transparent', color: 'inherit' },
                    }),
                  ),
                  h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 100px', gap: 8 } },
                    h('label', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                      h('span', { style: { fontSize: 12, opacity: 0.8 } }, 'POP3 服务器 (SSL)'),
                      h('input', {
                        value: cfgPop3Host,
                        onChange: (e) => setCfgPop3Host(e.target.value),
                        style: { padding: '7px 10px', borderRadius: 6, border: borderStyle, background: 'transparent', color: 'inherit' },
                      }),
                    ),
                    h('label', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                      h('span', { style: { fontSize: 12, opacity: 0.8 } }, '端口'),
                      h('input', {
                        type: 'number',
                        value: cfgPop3Port,
                        onChange: (e) => setCfgPop3Port(e.target.value),
                        style: { padding: '7px 10px', borderRadius: 6, border: borderStyle, background: 'transparent', color: 'inherit' },
                      }),
                    ),
                  ),
                  h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 100px', gap: 8 } },
                    h('label', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                      h('span', { style: { fontSize: 12, opacity: 0.8 } }, 'SMTP 服务器 (SSL)'),
                      h('input', {
                        value: cfgSmtpHost,
                        onChange: (e) => setCfgSmtpHost(e.target.value),
                        style: { padding: '7px 10px', borderRadius: 6, border: borderStyle, background: 'transparent', color: 'inherit' },
                      }),
                    ),
                    h('label', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                      h('span', { style: { fontSize: 12, opacity: 0.8 } }, '端口'),
                      h('input', {
                        type: 'number',
                        value: cfgSmtpPort,
                        onChange: (e) => setCfgSmtpPort(e.target.value),
                        style: { padding: '7px 10px', borderRadius: 6, border: borderStyle, background: 'transparent', color: 'inherit' },
                      }),
                    ),
                  ),
                  h('div', { style: { display: 'flex', gap: 8, marginTop: 4 } },
                    h('button', { type: 'submit', disabled: savingCfg, style: { padding: '6px 14px', borderRadius: 6, border: borderStyle, cursor: 'pointer' } }, savingCfg ? '保存中...' : '保存配置'),
                    h('button', { type: 'button', onClick: () => setConfiguring(false), style: { padding: '6px 14px', borderRadius: 6, border: borderStyle, cursor: 'pointer' } }, '取消'),
                  ),
                )
              : composing
              ? h(
                  'form',
                  { onSubmit: handleSend, style: { display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 680 } },
                  h('strong', { style: { fontSize: 15 } }, '撰写新邮件'),
                  h('input', {
                    required: true,
                    placeholder: '收件人（多个用逗号分隔）',
                    value: sendTo,
                    onChange: (e) => setSendTo(e.target.value),
                    style: { padding: '7px 10px', borderRadius: 6, border: borderStyle, background: 'transparent', color: 'inherit' },
                  }),
                  h('input', {
                    required: true,
                    placeholder: '邮件主题',
                    value: sendSubject,
                    onChange: (e) => setSendSubject(e.target.value),
                    style: { padding: '7px 10px', borderRadius: 6, border: borderStyle, background: 'transparent', color: 'inherit' },
                  }),
                  h('textarea', {
                    required: true,
                    rows: 12,
                    placeholder: '邮件正文...',
                    value: sendText,
                    onChange: (e) => setSendText(e.target.value),
                    style: { padding: '8px 10px', borderRadius: 6, border: borderStyle, background: 'transparent', color: 'inherit', resize: 'vertical' },
                  }),
                  h(
                    'div',
                    { style: { display: 'flex', gap: 8 } },
                    h('button', { type: 'submit', style: { padding: '6px 14px', borderRadius: 6, border: borderStyle, cursor: 'pointer' } }, '发送'),
                    h(
                      'button',
                      { type: 'button', onClick: () => setComposing(false), style: { padding: '6px 14px', borderRadius: 6, border: borderStyle, cursor: 'pointer' } },
                      '取消',
                    ),
                  ),
                )
              : reading
                ? h('div', { style: { opacity: 0.7 } }, '正在读取邮件正文...')
                : selected
                  ? h(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                      h('h2', { style: { margin: 0, fontSize: 17 } }, selected.subject || '(无主题)'),
                      h(
                        'div',
                        { style: { fontSize: 12, opacity: 0.8, lineHeight: 1.6, paddingBottom: 10, borderBottom: borderStyle } },
                        h('div', null, `发件人：${selected.from || ''}`),
                        h('div', null, `收件人：${selected.to || ''}`),
                        selected.cc ? h('div', null, `抄送：${selected.cc}`) : null,
                        h('div', null, `时间：${formatTime(selected.date)}`),
                        selected.attachments?.length
                          ? h(
                              'div',
                              null,
                              `附件 (${selected.attachments.length})：${selected.attachments.map((a) => `${a.filename} (${a.size}B)`).join(', ')}`,
                            )
                          : null,
                      ),
                      h(
                        'pre',
                        {
                          style: {
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                            fontFamily: 'inherit',
                            margin: 0,
                            lineHeight: 1.6,
                          },
                        },
                        selected.text || '(无正文内容)',
                      ),
                      h(
                        'form',
                        { onSubmit: handleReply, style: { marginTop: 14, paddingTop: 12, borderTop: borderStyle, display: 'flex', flexDirection: 'column', gap: 8 } },
                        h('strong', null, '快速回复'),
                        h('textarea', {
                          rows: 4,
                          placeholder: '输入回复内容...',
                          value: replyText,
                          onChange: (e) => setReplyText(e.target.value),
                          style: { padding: '8px 10px', borderRadius: 6, border: borderStyle, background: 'transparent', color: 'inherit' },
                        }),
                        h(
                          'div',
                          null,
                          h('button', { type: 'submit', style: { padding: '6px 14px', borderRadius: 6, border: borderStyle, cursor: 'pointer' } }, '发送回复'),
                        ),
                      ),
                    )
                  : h('div', { style: { opacity: 0.6 } }, '从左侧选择一封邮件查看正文，或点击右上角“写邮件”。'),
          ),
        ),
      );
    }

    const inject = ['slots', 'locale'];

    function apply(ctx) {
      ctx.effect(
        () =>
          ctx.locale.register(NS, {
            en: { panel: 'Mail' },
            zh: { panel: '邮箱' },
          }),
        'dsh-mail: dictionaries',
      );
      const t = ctx.locale.bind(NS);

      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 25,
            label: () => t('panel'),
            locale: NS,
          },
          MailPanelIcon,
        ),
      );

      ctx.slots.inject('main', function* () {
        yield ctx.slots.register(
          {
            name: 'main',
            key: PANEL_ID,
            locale: NS,
          },
          MailPage,
        );
      });
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
