import { openDialog } from './dialog.js';
import { icon } from './icons.js';
import { matchModels } from './ai-core.mjs';

const presets = {
  ollama: { name: 'Ollama', address: 'http://127.0.0.1:11434/v1', kind: 'local' },
  lm: { name: 'LM Studio', address: 'http://127.0.0.1:1234/v1', kind: 'local' },
  remote: { name: '', address: '', kind: 'remote' },
};

export function editProfile({ profile, offerDefault, discover, save, onSaved }) {
  const saved = profile ?? {};
  const dialog = openDialog(`
    <header class="dialog-head">
      <h2 class="dialog-title">${profile ? '编辑服务' : '添加文本服务'}</h2>
      <button type="button" class="dialog-close" data-dialog-dismiss aria-label="关闭弹窗">×</button>
    </header>
    <form novalidate>
      <div class="profile-layout">
        <section class="profile-connection">
          <h3>连接设置</h3>
          <div class="profile-pair">
            ${profile ? '' : `<label class="ai-field"><span>服务预设</span>
              <select name="preset">
                <option value="remote">OpenAI 兼容</option>
                <option value="ollama">Ollama</option>
                <option value="lm">LM Studio</option>
              </select></label>`}
            <label class="ai-field"><span>服务类型</span>
              <select name="kind"><option value="remote">远程服务</option><option value="local">本机服务</option></select>
            </label>
          </div>
          <label class="ai-field"><span>显示名称</span>
            <input name="name" placeholder="日常写作" required maxlength="128" autocomplete="off">
          </label>
          <label class="ai-field"><span>基础地址</span>
            <input type="url" name="baseUrl" required spellcheck="false" autocomplete="off">
          </label>
          <label class="ai-field"><span>API 密钥 <small>${saved.hasKey ? '留空沿用已保存的密钥' : '选填'}</small></span>
            <input name="key" type="password" placeholder="${saved.hasKey ? '已保存' : '按服务要求填写'}" autocomplete="new-password">
          </label>
          ${saved.hasKey ? '<label class="ai-check"><input name="clearKey" type="checkbox">清除已保存的密钥</label>' : ''}
          <label class="ai-field"><span>使用模型 <small class="narrow-model-hint">可从下方列表选择</small></span>
            <input name="model" required placeholder="从列表选择或手动输入模型 ID" autocomplete="off" spellcheck="false">
          </label>
          ${offerDefault ? '<label class="ai-check"><input type="checkbox" name="setDefault" checked>设为默认服务</label>' : ''}
        </section>
        <section class="model-browser" aria-label="可用模型">
          <div class="model-browser-head">
            <h3>可用模型 <small data-count aria-live="polite"></small></h3>
            <button type="button" class="ai-btn ai-quiet" data-discover="models">获取列表</button>
          </div>
          <label class="model-search">
            ${icon('search')}
            <input type="search" aria-label="搜索模型" autocomplete="off" spellcheck="false" placeholder="搜索模型，多个关键词用空格分隔" disabled>
          </label>
          <div class="model-results">
            <div data-model-list role="radiogroup" aria-label="选择模型"></div>
            <p data-list-status role="status">填写地址和密钥后，点击「获取列表」。</p>
          </div>
        </section>
      </div>
      <footer class="ai-actions">
        <button type="button" class="ai-btn" data-discover="test">测试连接</button>
        <span data-discovery-status role="status">仅发送固定测试文字</span>
        <button type="button" class="ai-btn ai-quiet" data-ai="cancel">取消</button>
        <button type="submit" class="ai-btn ai-primary">保存连接</button>
      </footer>
    </form>`, 'ai-modal profile-dialog');
  const form = dialog.querySelector('form');
  const { preset, kind, baseUrl, key, clearKey, model, setDefault } = form.elements;
  const name = form.elements.namedItem('name');
  const search = form.querySelector('[type="search"]');
  const list = form.querySelector('[data-model-list]');
  const listStatus = form.querySelector('[data-list-status]');
  const testStatus = form.querySelector('[data-discovery-status]');
  const count = form.querySelector('[data-count]');
  const refresh = form.querySelector('[data-discover="models"]');
  const test = form.querySelector('[data-discover="test"]');
  const feedback = dialog.querySelector('.dialog-feedback');
  const submit = form.querySelector('[type="submit"]');
  const cancel = form.querySelector('[data-ai="cancel"]');
  let models = [];
  let checkedMs = null;
  let request;
  let saving = false;

  name.value = saved.name ?? '';
  kind.value = saved.kind ?? 'remote';
  baseUrl.value = saved.baseUrl ?? '';
  model.value = saved.model ?? '';
  function updateHint() {
    baseUrl.placeholder = kind.value === 'local' ? 'http://127.0.0.1:8080/v1' : 'https://api.example.com/v1';
  }
  updateHint();

  function resetTest() {
    checkedMs = null;
    testStatus.textContent = '仅发送固定测试文字';
    testStatus.classList.remove('model-danger', 'model-success');
  }

  function showResults() {
    const query = search.value.trim().toLowerCase();
    const matches = matchModels(models, query);
    count.textContent = query ? `${matches.length} / ${models.length}` : String(models.length);
    list.replaceChildren();
    const rows = document.createDocumentFragment();
    for (const id of matches) {
      const row = document.createElement('label');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'choice';
      radio.value = id;
      radio.checked = id === model.value.trim();
      row.append(radio, document.createTextNode(id));
      rows.append(row);
    }
    list.append(rows);
    list.parentElement.scrollTop = 0;
    listStatus.textContent = matches.length ? '' : query ? '没有匹配的模型，按 Esc 清空关键词或手动输入模型 ID。' : '服务未返回模型，可手动输入模型 ID。';
    const selected = list.querySelector(':checked')?.parentElement;
    if (!query && selected) {
      const scroller = list.parentElement;
      scroller.scrollTop = selected.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientHeight / 2;
    }
  }

  function abortRequest() {
    request?.controller.abort();
    request = null;
    refresh.disabled = test.disabled = false;
    refresh.textContent = models.length ? '刷新列表' : '获取列表';
    test.textContent = '测试连接';
  }

  function invalidateConnection() {
    models = [];
    abortRequest();
    resetTest();
    search.value = count.textContent = '';
    search.disabled = true;
    list.replaceChildren();
    listStatus.classList.remove('model-danger');
    listStatus.textContent = '点击「获取列表」查看可用模型，也可手动输入模型 ID。';
  }

  function showError(message, input) {
    feedback.classList.add('error');
    feedback.textContent = message;
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', feedback.id);
      input.focus();
    }
  }
  feedback.id = dialog.getAttribute('aria-labelledby') + '-error';
  function clearError() {
    feedback.textContent = '';
    const invalid = form.querySelector('[aria-invalid]');
    invalid?.removeAttribute('aria-invalid');
    invalid?.removeAttribute('aria-describedby');
  }
  function values(operation) {
    clearError();
    const address = baseUrl.value.trim().replace(/\/+$/, '');
    if (operation === 'save' && !name.value.trim()) return showError('请填写服务名称。', name);
    let url;
    try { url = new URL(address); } catch { return showError('请填写完整的服务地址。', baseUrl); }
    if (!/^https?:$/.test(url.protocol) || url.search || url.hash || url.username || url.password)
      return showError('请使用不带凭据和查询参数的 HTTP 或 HTTPS 地址。', baseUrl);
    const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(url.hostname);
    if (kind.value === 'local' && !local) return showError('本机服务请使用回环地址，或切换为远程服务。', kind);
    if (kind.value === 'remote' && !local && url.protocol !== 'https:') return showError('远程服务需要 HTTPS 地址。', baseUrl);
    if (saved.hasKey && saved.baseUrl !== address && !key.value.trim() && !clearKey.checked)
      return showError('地址已变更，请填写新密钥或勾选清除原密钥。', key);
    if (operation !== 'models' && !model.value.trim()) return showError('请先选择模型或输入模型 ID。', model);
    return {
      kind:kind.value, baseUrl:address, model:model.value.trim(),
      key:key.value.trim(), clearKey:!!clearKey?.checked
    };
  }

  async function probe(operation) {
    if (saving) return;
    const data = values(operation);
    if (!data) return;
    abortRequest();
    const controller = new AbortController();
    request = {controller, operation};
    const loading = operation === 'models';
    const focusSearch = loading && document.activeElement === refresh;
    const status = loading ? listStatus : testStatus;
    status.classList.remove('model-danger', 'model-success');
    if (loading) {
      models = [];
      list.replaceChildren();
      search.disabled = true;
      count.textContent = '';
      refresh.textContent = '获取中…';
      status.textContent = '正在读取模型列表…';
    } else {
      checkedMs = null;
      test.textContent = '测试中…';
      status.textContent = '正在等待模型回复…';
    }
    refresh.disabled = test.disabled = true;
    try {
      const result = await discover({ ...data, profileId:saved.id ?? '', operation }, controller.signal);
      if (controller.signal.aborted || !dialog.open) return;
      if (loading) {
        models = result.models;
        search.disabled = !models.length;
        showResults();
        if (focusSearch && models.length && [refresh,document.body,dialog].includes(document.activeElement)) search.focus();
      } else {
        checkedMs = result.elapsedMs;
        testStatus.classList.add('model-success');
        testStatus.textContent = `连接成功 · ${result.elapsedMs} ms`;
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      status.classList.add('model-danger');
      status.textContent = error.message + (loading ? '。可以重试或手动输入模型 ID。' : '');
    } finally {
      if (request?.controller === controller) abortRequest();
    }
  }

  form.addEventListener('input', clearError);
  for (const input of [baseUrl, kind, key, clearKey]) {
    input?.addEventListener('input', () => {
      if (clearKey) {
        if (input === clearKey && clearKey.checked) key.value = '';
        if (key.value) clearKey.checked = false;
      }
      updateHint();
      invalidateConnection();
    });
  }
  function updateModel() {
    if (request?.operation === 'test') abortRequest();
    resetTest();
    for (const radio of list.querySelectorAll('input')) radio.checked = radio.value === model.value.trim();
  }
  model.oninput = updateModel;
  list.onchange = event => {
    model.value = event.target.value;
    updateModel();
  };
  search.oninput = showResults;
  search.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && search.value) {
      event.preventDefault();
      search.value = '';
      showResults();
    }
    if (event.key === 'Enter' || event.key === 'ArrowDown') {
      event.preventDefault();
      const first = list.querySelector('input');
      if (event.key === 'Enter') first?.click();
      first?.focus();
    }
  };
  list.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.target.click();
    }
  };
  if (preset) {
    let previous = presets.remote;
    preset.onchange = () => {
      const next = presets[preset.value];
      if (!name.value || name.value === previous.name) name.value = next.name;
      if (baseUrl.value !== next.address) {
        key.value = '';
        model.value = '';
      }
      baseUrl.value = next.address;
      kind.value = next.kind;
      previous = next;
      updateHint();
      invalidateConnection();
      if (next.address) void probe('models');
    };
  }
  refresh.onclick = () => void probe('models');
  test.onclick = () => void probe('test');
  cancel.onclick = () => dialog.close();
  dialog.addEventListener('close', abortRequest, { once:true });
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    const data = values('save');
    if (!data) return;
    abortRequest();
    saving = true;
    dialog.querySelector('.dialog-body').inert = true;
    test.disabled = cancel.disabled = submit.disabled = dialog.querySelector('.dialog-close').disabled = true;
    submit.textContent = '保存中…';
    try {
      const result = await save({ ...data, name:name.value.trim(), setDefault:!!setDefault?.checked });
      dialog.close();
      onSaved(result, checkedMs);
    } catch (error) {
      showError(error.message);
    } finally {
      saving = false;
      dialog.querySelector('.dialog-body').inert = false;
      test.disabled = cancel.disabled = submit.disabled = dialog.querySelector('.dialog-close').disabled = false;
      submit.textContent = '保存连接';
    }
  };
  if (profile) void probe('models');
}
