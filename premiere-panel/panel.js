(function () {
  'use strict';
  // This is a fixed, read-only host query. No client-supplied script is executed.
  var query = '(function(){try{var p=app.project;return "VIZPEX_STATUS|"+(p?"1":"0")+"|"+(p&&p.activeSequence?"1":"0");}catch(e){return "VIZPEX_ERROR";}}())';
  var button = document.getElementById('check');
  var host = document.getElementById('host-status');
  var project = document.getElementById('project-status');
  var sequence = document.getElementById('sequence-status');
  var detail = document.getElementById('detail');
  function setStatus(element, text, state) {
    element.textContent = text;
    element.className = 'value ' + state;
  }
  function checkHost() {
    if (!window.__adobe_cep__ || typeof window.__adobe_cep__.evalScript !== 'function') {
      setStatus(host, 'Unavailable', 'error');
      detail.textContent = 'Open this panel inside Premiere Pro. The MCP bridge is not yet implemented.';
      return;
    }
    button.disabled = true;
    window.__adobe_cep__.evalScript(query, function (result) {
      button.disabled = false;
      var match = /^VIZPEX_STATUS\|([01])\|([01])$/.exec(String(result));
      if (!match) {
        setStatus(host, 'Check failed', 'error');
        setStatus(project, 'Unknown', '');
        setStatus(sequence, 'Unknown', '');
        detail.textContent = 'Premiere did not return a valid response. The MCP bridge is not yet implemented.';
        return;
      }
      setStatus(host, 'Connected', 'ready');
      setStatus(project, match[1] === '1' ? 'Open' : 'Not open', match[1] === '1' ? 'ready' : '');
      setStatus(sequence, match[2] === '1' ? 'Open' : 'Not open', match[2] === '1' ? 'ready' : '');
      detail.textContent = 'Premiere answered the read-only check. Vizpex MCP is not connected yet.';
    });
  }
  button.addEventListener('click', function () {
    checkHost();
  });
  checkHost();
}());
