/* Shared logic for KubeDeck property inspectors (Ulanzi Studio / Taurilanzi). */
(function () {
  var form = document.getElementById('property-inspector');
  if (!form) return;
  var status = document.getElementById('save-status');
  var actionUuid = Utils.getQueryParams('uuid') || form.getAttribute('data-action');
  var contextSelect = form.querySelector('select[name="context"]');
  var kubeconfigInput = form.querySelector('input[name="kubeconfig"]');
  var pendingContext = '';

  function setStatus(text) {
    if (!status) return;
    status.textContent = text;
  }

  $UD.connect(actionUuid);

  // ---------------------------------------------------------------- contexts
  function ensureContextOption(value) {
    if (!contextSelect) return;
    var exists = Array.prototype.some.call(contextSelect.options, function (option) {
      return option.value === value;
    });
    if (!exists) {
      var opt = document.createElement('option');
      opt.value = value;
      opt.textContent = value;
      contextSelect.appendChild(opt);
    }
  }

  function applyContextValue(value) {
    pendingContext = value || '';
    if (!contextSelect) return;
    if (pendingContext) ensureContextOption(pendingContext);
    contextSelect.value = pendingContext;
  }

  function populateContexts(message) {
    if (!contextSelect) return;
    var value = pendingContext;
    contextSelect.innerHTML = '';
    var base = document.createElement('option');
    base.value = '';
    base.textContent = 'Current context (from kubeconfig)';
    contextSelect.appendChild(base);
    var names = (message && Array.isArray(message.contexts) && message.contexts) || [];
    for (var i = 0; i < names.length; i += 1) {
      var opt = document.createElement('option');
      opt.value = names[i];
      opt.textContent = names[i] + (message && names[i] === message.current ? ' (current)' : '');
      contextSelect.appendChild(opt);
    }
    applyContextValue(value);
    if (message && !message.ok && message.error) {
      var hint = document.createElement('option');
      hint.disabled = true;
      hint.textContent = 'Kubeconfig error: ' + String(message.error).slice(0, 70);
      contextSelect.appendChild(hint);
    }
  }

  var requestContexts = Utils.debounce(function () {
    $UD.sendToPlugin({
      cmd: 'contexts',
      kubeconfig: kubeconfigInput ? kubeconfigInput.value : '',
    });
  }, 200);

  if (contextSelect) {
    contextSelect.addEventListener('change', function () {
      pendingContext = contextSelect.value || '';
    });
  }
  if (kubeconfigInput) {
    kubeconfigInput.addEventListener('change', requestContexts);
  }

  // ------------------------------------------------------------ load settings
  function load(param) {
    if (!param || typeof param !== 'object') return;
    try {
      Utils.setFormValue(param, form);
    } catch (err) {
      console.warn('[kubedeck] could not load settings', err);
    }
    if (Object.prototype.hasOwnProperty.call(param, 'context')) applyContextValue(param.context);
    requestContexts();
  }

  $UD.onConnected(function () {
    setStatus('');
    requestContexts();
  });
  $UD.onAdd(function (message) {
    load(message.param);
  });
  $UD.onParamFromApp(function (message) {
    load(message.param);
  });

  // --------------------------------------------------------------- test button
  var testBlock = document.createElement('div');
  testBlock.className = 'uspi-item';
  testBlock.id = 'kubedeck-test-block';
  testBlock.style.cssText = 'display:block;margin-top:4px;';
  var testButton = document.createElement('button');
  testButton.type = 'button';
  testButton.id = 'kubedeck-test-btn';
  testButton.className = 'uspi-item-value';
  testButton.textContent = 'Test connection';
  testButton.style.cssText =
    'display:block;width:100%;padding:9px 10px;border-radius:6px;border:1px solid #4b5563;' +
    'background:#2f3540;color:#e5e7eb;font-weight:600;cursor:pointer;';
  var testResult = document.createElement('div');
  testResult.id = 'kubedeck-test-result';
  testResult.setAttribute('role', 'status');
  testResult.setAttribute('aria-live', 'polite');
  testResult.style.cssText = 'margin-top:10px;font-size:12px;line-height:1.55;display:flex;flex-direction:column;gap:3px;';
  testBlock.appendChild(testButton);
  testBlock.appendChild(testResult);
  form.appendChild(testBlock);

  var pendingTest = false;

  function appendLine(ok, text) {
    var row = document.createElement('div');
    row.style.color = ok ? '#86efac' : '#fca5a5';
    row.textContent = (ok ? '✓ ' : '✗ ') + text;
    testResult.appendChild(row);
  }

  function renderTestResult(message) {
    testResult.innerHTML = '';
    if (!message || typeof message !== 'object') {
      appendLine(false, 'No response from the plugin');
      return;
    }
    if (Array.isArray(message.steps)) {
      message.steps.forEach(function (step) {
        appendLine(Boolean(step.ok), String(step.message || step.id));
      });
    }
    if (Array.isArray(message.metrics)) {
      var labels = { cpu: 'CPU', ram: 'RAM', storage: 'Storage', pods: 'Pods' };
      message.metrics.forEach(function (metric) {
        var label = labels[metric.id] || metric.id;
        appendLine(Boolean(metric.ok), metric.ok ? label + ' available' : label + ': ' + (metric.error || 'unavailable'));
      });
    }
    if (!message.steps && message.error) appendLine(false, String(message.error));
  }

  testButton.addEventListener('click', function () {
    if (pendingTest) return;
    pendingTest = true;
    testButton.disabled = true;
    testButton.textContent = 'Testing…';
    testResult.innerHTML = '';
    var waiting = document.createElement('div');
    waiting.style.color = '#cbd5e1';
    waiting.textContent = 'Checking kubeconfig, Kubernetes API and metrics…';
    testResult.appendChild(waiting);
    var params = Utils.getFormValue(form);
    var payload = { cmd: 'test' };
    Object.keys(params).forEach(function (key) {
      payload[key] = params[key];
    });
    $UD.sendToPlugin(payload);
    window.setTimeout(function () {
      if (!pendingTest) return;
      pendingTest = false;
      testButton.disabled = false;
      testButton.textContent = 'Test connection';
      testResult.innerHTML = '';
      appendLine(false, 'No response from the plugin within 20 seconds');
    }, 20000);
  });

  $UD.onSendToPropertyInspector(function (message) {
    var payload = message && message.payload ? message.payload : message;
    if (!payload || typeof payload !== 'object') return;
    if (payload.cmd === 'contexts') {
      populateContexts(payload);
    } else if (payload.cmd === 'test-result') {
      pendingTest = false;
      testButton.disabled = false;
      testButton.textContent = 'Test connection';
      renderTestResult(payload);
    }
  });

  // --------------------------------------------------------------------- save
  var save = Utils.debounce(function () {
    try {
      var params = Utils.getFormValue(form);
      pendingContext = params.context || '';
      $UD.sendParamFromPlugin(params);
      setStatus('Saved');
    } catch (err) {
      console.warn('[kubedeck] could not save settings', err);
      setStatus('Error saving');
    }
  }, 180);

  form.addEventListener('change', save);
  form.addEventListener('input', save);
  form.addEventListener('submit', function (event) {
    event.preventDefault();
    save();
  });

  requestContexts();
})();
