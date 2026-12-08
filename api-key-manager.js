/**
 * BYOK API Key Manager — guarda a chave SÓ no localStorage deste navegador.
 * A chave nunca vai para nenhum servidor nosso: ela só viaja para openrouter.ai,
 * direto do navegador do membro.
 *
 * Cérebro IA usa UMA chave OpenRouter (Hard Rule #19 — um BYOK alcança todos os
 * provedores) para o fichamento dos documentos, as contradições, a prova e a transcrição
 * de páginas escaneadas (modelo de leitura de imagem). Ler, converter, ocultar dados
 * sensíveis e montar a pasta funcionam sem chave.
 */
const ApiKeyManager = (function() {
  const STORAGE_PREFIX = 'cerebro-ia_apikey_';
  const SKIP_SLOT = 'cerebro-ia_skipkey';

  const AI_SERVICES = {
    openrouter: {
      name: 'OpenRouter',
      placeholder: 'sk-or-v1-...',
      helpUrl: 'https://openrouter.ai/keys',
      prefix: 'sk-or-',
      required: true
    }
  };

  const ENABLED_SERVICES = ['openrouter'];

  // ── Catálogo de modelos (Hard Rule #19 + protocols/model-selection.md) ──
  // Conferido contra o catálogo VIVO da OpenRouter (GET /api/v1/models, 464 modelos) e o ranking da semana
  // (openrouter.ai/rankings) em 2026-12-07 (os 10 primeiros da semana estão aqui):
  // todos os ids existem (COR-048/090). Os grátis têm limite de uso por minuto e o provedor pode
  // guardar o que recebe — dito na tela.
  const AI_MODELS = {
    claude: {
      label: 'Claude (Anthropic)',
      models: [
        { id: 'anthropic/claude-haiku-5.5', name: 'Claude Haiku 5.5 — rápido e barato (recomendado)' },
        { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5' },
        { id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5' },
        { id: 'anthropic/claude-fable-5.2', name: 'Claude Fable 5.2 — topo de linha (caro)' }
      ]
    },
    openai: {
      label: 'OpenAI',
      models: [
        { id: 'openai/gpt-6-luna', name: 'GPT-6 Luna — rápido e barato' },
        { id: 'openai/gpt-6.1-terra', name: 'GPT-6.1 Terra' },
        { id: 'openai/gpt-6.2-sol', name: 'GPT-6.2 Sol' },
        { id: 'openai/gpt-6.2-astra', name: 'GPT-6.2 Astra — topo de linha (caro)' },
        { id: 'openai/gpt-5-mini', name: 'GPT-5 mini' }
      ]
    },
    google: {
      label: 'Google (Gemini)',
      models: [
        { id: 'google/gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
        { id: 'google/gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash Lite — o mais barato' },
        { id: 'google/gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
        { id: 'google/gemini-4-neon', name: 'Gemini 4 Neon — topo de linha (caro)' }
      ]
    },
    deepseek: {
      label: 'DeepSeek',
      models: [
        { id: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash 1017 — o mais usado da semana, muito barato' },
        { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash — muito barato' },
        { id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
        { id: 'deepseek/deepseek-v3.2', name: 'DeepSeek V3.2' }
      ]
    },
    trending: {
      label: 'Em alta na OpenRouter (ranking de 07/12/2026)',
      models: [
        { id: 'z-ai/glm-5.3-flash', name: 'GLM 5.3 Flash — muito barato' },
        { id: 'tencent/hy4-flash', name: 'Tencent HY4 Flash — muito barato' },
        { id: 'moonshotai/kimi-k3.1-pro', name: 'Kimi K3.1 Pro' },
        { id: 'minimax/minimax-m3.1-flash', name: 'MiniMax M3.1 Flash' },
        { id: 'z-ai/glm-5.3', name: 'GLM 5.3' },
        { id: 'z-ai/glm-5.4', name: 'GLM 5.4' },
        { id: 'minimax/minimax-m4', name: 'MiniMax M4' },
        { id: 'qwen/qwen4-35b-a3b', name: 'Qwen4 35B A3B — muito barato' },
        { id: 'x-ai/grok-4.7', name: 'Grok 4.7' }
      ]
    },
    free: {
      label: 'Grátis (com limite de uso; o provedor pode guardar o texto)',
      models: [
        { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron 3 Ultra — grátis' },
        { id: 'nvidia/nemotron-3.5-lightning:free', name: 'Nemotron 3.5 Lightning — grátis' },
        { id: 'nvidia/nemotron-3.5-super-vl:free', name: 'Nemotron 3.5 Super VL — grátis (também lê imagem)' },
        { id: 'google/gemma-4-31b-it:free', name: 'Gemma 4 31B — grátis' }
      ]
    }
  };

  const DEFAULT_MODEL = 'anthropic/claude-haiku-5.5';
  // Leitura de imagem (páginas escaneadas e fotos de documentos). Conferidos no catálogo vivo em
  // 2026-12-07: todos aceitam imagem (architecture.input_modalities). O grátis transcreveu uma página
  // escaneada de verdade em 12,8 s com custo 0 no teste de viabilidade.
  const VISION_MODELS = [
    { id: 'nvidia/nemotron-3.5-super-vl:free', name: 'Nemotron 3.5 Super VL — grátis (com limite de uso)' },
    { id: 'anthropic/claude-haiku-5.5', name: 'Claude Haiku 5.5 — barato e caprichado' },
    { id: 'google/gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite — barato' },
    { id: 'openai/gpt-6-luna', name: 'GPT-6 Luna — barato' },
    { id: 'qwen/qwen3.8-flash', name: 'Qwen 3.8 Flash — barato' },
    { id: 'google/gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
    { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5 — o mais caprichado (mais caro)' }
  ];
  const DEFAULT_VISION = 'nvidia/nemotron-3.5-super-vl:free';
  const VISION_SLOT = STORAGE_PREFIX + 'vision';
  function getVisionModel() {
    try { const v = localStorage.getItem(VISION_SLOT); return v && VISION_MODELS.some(function(m) { return m.id === v; }) ? v : DEFAULT_VISION; }
    catch { return DEFAULT_VISION; }
  }
  function setVisionModel(id) { try { localStorage.setItem(VISION_SLOT, id); } catch { /* sem localStorage */ } }
  function renderVisionPicker(selectId) {
    const select = document.getElementById(selectId || 'vision-model-select');
    if (!select) return;
    select.innerHTML = '';
    const cur = getVisionModel();
    VISION_MODELS.forEach(function(m) {
      const opt = document.createElement('option');
      opt.value = m.id; opt.textContent = m.name; if (m.id === cur) opt.selected = true;
      select.appendChild(opt);
    });
    if (!select._visionWired) { select._visionWired = true; select.addEventListener('change', function() { setVisionModel(select.value); }); }
  }
  const MODEL_STORAGE_SLOT = STORAGE_PREFIX + 'model';
  const MODEL_SELECTS = ['model-select', 'key-model-select', 'model-select-modal'];

  function allModelIds() {
    const ids = [];
    Object.keys(AI_MODELS).forEach(function(g) { AI_MODELS[g].models.forEach(function(m) { ids.push(m.id); }); });
    return ids;
  }
  function isKnown(id) { return allModelIds().indexOf(id) >= 0; }

  function modelName(id) {
    let found = '';
    Object.keys(AI_MODELS).forEach(function(g) {
      AI_MODELS[g].models.forEach(function(m) { if (m.id === id) found = m.name.split(' — ')[0].replace(/\s*\(.*\)$/, ''); });
    });
    return found || id;
  }

  function read(slot, fallback) {
    try { const v = localStorage.getItem(slot); return v && isKnown(v) ? v : fallback; }
    catch { return fallback; }
  }
  function getModel() { return read(MODEL_STORAGE_SLOT, DEFAULT_MODEL); }

  function sync(ids, value) {
    ids.forEach(function(id) {
      const s = document.getElementById(id);
      if (s && s.options && s.options.length && s.value !== value) s.value = value;
    });
  }
  function setModel(modelId) {
    if (!modelId) return;
    try { localStorage.setItem(MODEL_STORAGE_SLOT, modelId); } catch { /* sem localStorage */ }
    sync(MODEL_SELECTS, modelId); // COR-055: todo seletor já desenhado fica igual
    document.dispatchEvent(new CustomEvent('cerebro:model-changed'));
  }

  function fillSelect(select, current) {
    select.innerHTML = '';
    Object.keys(AI_MODELS).forEach(function(group) {
      const g = AI_MODELS[group];
      const og = document.createElement('optgroup');
      og.label = g.label;
      g.models.forEach(function(m) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.name;
        if (m.id === current) opt.selected = true;
        og.appendChild(opt);
      });
      select.appendChild(og);
    });
  }

  // Preenche um <select> do modelo principal (COR-041: cada <select> precisa da sua chamada).
  function renderModelPicker(selectId) {
    const select = document.getElementById(selectId || 'model-select');
    if (!select) return;
    fillSelect(select, getModel());
    if (!select._modelWired) {
      select._modelWired = true;
      select.addEventListener('change', function() { setModel(select.value); });
    }
  }

  function getKey(service) {
    try { return localStorage.getItem(STORAGE_PREFIX + service) || ''; }
    catch { return ''; }
  }

  function setKey(service, key) {
    try {
      if (key) localStorage.setItem(STORAGE_PREFIX + service, key.trim());
      else localStorage.removeItem(STORAGE_PREFIX + service);
    } catch { /* sem localStorage */ }
    document.dispatchEvent(new CustomEvent('cerebro:keys-changed'));
  }

  function clearAllKeys() {
    ENABLED_SERVICES.forEach(function(svc) {
      try { localStorage.removeItem(STORAGE_PREFIX + svc); } catch {}
    });
    try { localStorage.removeItem(SKIP_SLOT); } catch {}
    document.dispatchEvent(new CustomEvent('cerebro:keys-changed'));
  }

  function hasKey() {
    return ENABLED_SERVICES.some(function(svc) { return !!getKey(svc); });
  }
  // O gate pula a tela da chave para quem já tem chave OU já escolheu seguir sem ela (o extrato não usa IA).
  function hasRequiredKeys() {
    if (hasKey()) return true;
    try { return localStorage.getItem(SKIP_SLOT) === '1'; } catch { return false; }
  }

  function getActiveKey() {
    for (let i = 0; i < ENABLED_SERVICES.length; i++) {
      const key = getKey(ENABLED_SERVICES[i]);
      if (key) return { service: ENABLED_SERVICES[i], key: key, config: AI_SERVICES[ENABLED_SERVICES[i]] };
    }
    return null;
  }

  // Teste gratuito da chave (não gasta crédito): GET /api/v1/key.
  function testKey(key) {
    const ctrl = new AbortController();
    const t = setTimeout(function() { ctrl.abort(); }, 15000);
    return fetch('https://openrouter.ai/api/v1/key', {
      headers: { 'Authorization': 'Bearer ' + key },
      signal: ctrl.signal
    }).then(function(r) {
      clearTimeout(t);
      if (r.status === 401 || r.status === 403) return { ok: false, msg: 'A OpenRouter recusou esta chave. Confira se copiou a chave inteira.' };
      if (!r.ok) return { ok: false, msg: 'Não deu para conferir agora (erro ' + r.status + '). Tente de novo em instantes.' };
      return r.json().then(function(j) {
        const d = (j && j.data) || {};
        let extra = '';
        if (typeof d.limit_remaining === 'number') extra = ' Limite restante nesta chave: US$ ' + d.limit_remaining.toFixed(2).replace('.', ',') + '.';
        return { ok: true, msg: 'Chave válida.' + extra };
      });
    }, function() {
      clearTimeout(t);
      return { ok: false, msg: 'Sem conexão com a OpenRouter. Verifique a sua internet.' };
    });
  }

  function renderInputs(containerId) {
    const cid = containerId || 'key-inputs'; // o gate unificado chama renderInputs() sem argumento (COR-074)
    const container = document.getElementById(cid);
    if (!container) return;
    container.innerHTML = '';

    ENABLED_SERVICES.forEach(function(svc) {
      const config = AI_SERVICES[svc];
      if (!config) return;
      const currentKey = getKey(svc);
      const idBase = cid + '-' + svc;

      // Um <form> por chave: Enter testa a chave, e o navegador não reclama de
      // "campo de senha fora de formulário".
      const form = document.createElement('form');
      form.className = 'key-card';
      form.noValidate = true;

      const label = document.createElement('label');
      label.setAttribute('for', idBase);
      label.className = 'key-label';
      label.textContent = 'Chave da ' + config.name;

      const wrapper = document.createElement('div');
      wrapper.className = 'key-input-wrapper';

      const input = document.createElement('input');
      input.type = 'password';
      input.id = idBase;
      input.placeholder = config.placeholder;
      input.value = currentKey;
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.setAttribute('data-service', svc);
      input.setAttribute('aria-describedby', idBase + '-status');

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'key-toggle';
      toggleBtn.textContent = 'Mostrar';
      toggleBtn.setAttribute('aria-controls', idBase);
      toggleBtn.addEventListener('click', function() {
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        toggleBtn.textContent = show ? 'Ocultar' : 'Mostrar';
      });

      const testBtn = document.createElement('button');
      testBtn.type = 'submit';
      testBtn.className = 'btn-secondary key-test';
      testBtn.textContent = 'Testar chave';

      const status = document.createElement('p');
      status.className = 'key-status' + (currentKey ? ' saved' : '');
      status.id = idBase + '-status';
      status.setAttribute('role', 'status');
      status.textContent = currentKey ? 'Chave salva só neste navegador.' : 'Nenhuma chave configurada.';

      function hint(val) {
        if (!val) return 'Nenhuma chave configurada.';
        if (config.prefix && val.indexOf(config.prefix) !== 0) return 'Chave salva, mas ela não começa com "' + config.prefix + '". Confira se é uma chave da OpenRouter.';
        return 'Chave salva só neste navegador.';
      }

      input.addEventListener('input', function() {
        const val = input.value.trim();
        setKey(svc, val);
        status.className = 'key-status' + (val ? ' saved' : '');
        status.textContent = hint(val);
        updateContinueButton();
      });

      form.addEventListener('submit', function(e) {
        e.preventDefault();
        const val = input.value.trim();
        if (!val) { status.className = 'key-status bad'; status.textContent = 'Cole a sua chave antes de testar.'; input.focus(); return; }
        testBtn.disabled = true;
        status.className = 'key-status';
        status.textContent = 'Conferindo com a OpenRouter…';
        testKey(val).then(function(res) {
          status.className = 'key-status ' + (res.ok ? 'good' : 'bad');
          status.textContent = res.msg;
        }).finally(function() {
          testBtn.disabled = false;
          // o botão desabilitado soltou o foco no <body>: devolve ao botão, sem rolar (COR-101/COR-109)
          if (document.activeElement === document.body || !document.activeElement) { try { testBtn.focus({ preventScroll: true }); } catch (e) { /* ok */ } }
        });
      });

      wrapper.appendChild(input);
      wrapper.appendChild(toggleBtn);
      form.appendChild(label);
      form.appendChild(wrapper);
      const row = document.createElement('div');
      row.className = 'key-row';
      row.appendChild(status);
      row.appendChild(testBtn);
      form.appendChild(row);
      container.appendChild(form);
    });

    setupKeyScreenButtons();
    updateContinueButton();
    // O gate chama renderInputs() toda vez que mostra a tela da chave. O seletor de modelo era desenhado só uma
    // vez: depois de "Apagar meus dados" ele seguia mostrando o modelo de antes, e o app já usava o padrão (COR-120).
    if (cid === 'key-inputs') renderModelPicker('key-model-select');
  }

  function updateContinueButton() {
    const btn = document.getElementById('key-continue');
    if (btn) btn.disabled = !hasKey();
  }

  function setupKeyScreenButtons() {
    const continueBtn = document.getElementById('key-continue');
    const skipBtn = document.getElementById('key-skip');
    if (continueBtn) continueBtn.onclick = function() { MembershipGate.showScreen('app-screen'); };
    if (skipBtn) skipBtn.onclick = function() {
      try { localStorage.setItem(SKIP_SLOT, '1'); } catch { /* sem localStorage */ }
      MembershipGate.showScreen('app-screen');
    };
  }

  function setupModal() {
    const manageBtn = document.getElementById('manage-keys-btn');
    const modal = document.getElementById('key-modal');
    const closeBtn = document.getElementById('modal-close');
    const overlay = modal ? modal.querySelector('.modal-overlay') : null;
    const saveBtn = document.getElementById('modal-save');
    const clearBtn = document.getElementById('modal-clear');
    let lastFocus = null;
    let clearArmed = null;

    function openModal() {
      lastFocus = document.activeElement;
      renderInputs('modal-key-inputs');
      renderModelPicker('model-select-modal'); // no-op se o select não existir (COR-041)
      modal.hidden = false;
      const first = modal.querySelector('input');
      if (first) first.focus();
    }
    function closeModal() {
      if (!modal) return;
      modal.hidden = true;
      disarmClear();
      if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) {} }
    }
    function disarmClear() {
      if (clearArmed) { clearTimeout(clearArmed); clearArmed = null; }
      if (clearBtn) clearBtn.textContent = 'Apagar a chave deste navegador';
    }

    if (manageBtn && modal) manageBtn.addEventListener('click', openModal);
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    if (overlay) overlay.addEventListener('click', closeModal);
    if (saveBtn) saveBtn.addEventListener('click', closeModal);
    // Esc ouvido no documento enquanto o modal está aberto: funciona mesmo se o foco cair no <body> (COR-109)
    document.addEventListener('keydown', function(e) { if (e.key === 'Escape' && modal && !modal.hidden) closeModal(); });
    if (clearBtn) {
      clearBtn.addEventListener('click', function() {
        if (!clearArmed) {
          clearBtn.textContent = 'Toque de novo para apagar';
          clearArmed = setTimeout(disarmClear, 4000);
          return;
        }
        disarmClear();
        clearAllKeys();
        renderInputs('modal-key-inputs');
      });
    }
  }

  function init() {
    renderInputs('key-inputs');
    renderModelPicker('key-model-select'); // no-op se o select não existir (COR-041)
    setupModal();
  }

  return {
    init: init,
    getVisionModel: getVisionModel,
    renderVisionPicker: renderVisionPicker,
    visionName: function(id) { const m = VISION_MODELS.filter(function(x) { return x.id === id; })[0]; return m ? m.name.split(' — ')[0] : id; },
    getKey: getKey,
    setKey: setKey,
    clearAllKeys: clearAllKeys,
    hasRequiredKeys: hasRequiredKeys,
    hasKey: hasKey,
    getActiveKey: getActiveKey,
    renderInputs: renderInputs,
    testKey: testKey,
    ENABLED_SERVICES: ENABLED_SERVICES,
    AI_SERVICES: AI_SERVICES,
    AI_MODELS: AI_MODELS,
    DEFAULT_MODEL: DEFAULT_MODEL,
    allModelIds: allModelIds,
    modelName: modelName,
    getModel: getModel,
    setModel: setModel,
    renderModelPicker: renderModelPicker
  };
})();

window.ApiKeyManager = ApiKeyManager;

document.addEventListener('DOMContentLoaded', function() {
  ApiKeyManager.init();
});
