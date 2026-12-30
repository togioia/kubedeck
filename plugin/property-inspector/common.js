/* Shared logic for KubeDeck property inspectors (Ulanzi Studio / Taurilanzi). */
(function () {
  var form = document.getElementById('property-inspector');
  if (!form) return;
  var status = document.getElementById('save-status');
  var actionUuid = Utils.getQueryParams('uuid') || form.getAttribute('data-action');

  function setStatus(text) {
    if (!status) return;
    status.textContent = text;
  }

  $UD.connect(actionUuid);

  function load(param) {
    if (!param || typeof param !== 'object') return;
    try {
      Utils.setFormValue(param, form);
    } catch (err) {
      console.warn('[kubedeck] could not load settings', err);
    }
  }

  $UD.onConnected(function () {
    setStatus('');
  });
  $UD.onAdd(function (message) {
    load(message.param);
  });
  $UD.onParamFromApp(function (message) {
    load(message.param);
  });

  var save = Utils.debounce(function () {
    try {
      var params = Utils.getFormValue(form);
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
})();
