(function () {
  'use strict';
  var button = document.getElementById('inspect-sequence');
  var output = document.getElementById('sequence-inspection');
  button.addEventListener('click', function () {
    var config = window.VIZPEX_PANEL_CONFIG;
    var nodeRequire = typeof require === 'function' ? require :
      window.cep_node && typeof window.cep_node.require === 'function' ? window.cep_node.require : null;
    if (!config || !nodeRequire || typeof config.node !== 'string' || typeof config.sequenceHelper !== 'string') {
      output.textContent = 'Inspection unavailable. Reinstall the panel and connector.';
      return;
    }
    var child;
    try {
      var env = Object.assign({}, nodeRequire('process').env);
      if (typeof config.connectorDirectory === 'string' && config.connectorDirectory) {
        env.PATH = config.connectorDirectory + nodeRequire('path').delimiter + (env.PATH || '');
      }
      child = nodeRequire('child_process').spawn(config.node, [config.sequenceHelper], {
        shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: env
      });
    } catch {
      output.textContent = 'Could not start read-only inspection.';
      return;
    }
    button.disabled = true;
    output.textContent = 'Inspecting active sequence…';
    var text = '', done = false;
    var timer = setTimeout(function () { if (!done) child.kill(); }, 25000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', function (chunk) {
      text += chunk;
      if (text.length > 100000) child.kill();
    });
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      button.disabled = false;
      var result;
      try { result = JSON.parse(text); } catch { result = null; }
      var sequence = result && result.sequence;
      if (!result || result.ok !== true || result.editing_bridge !== false ||
          result.scope !== 'premiere-read-only-sequence-page' || !sequence || !sequence.pagination) {
        output.textContent = 'Sequence inspection failed; no edit was made.';
        return;
      }
      output.textContent = 'Sequence: ' + String(sequence.name || 'Unnamed') +
        ' | clips shown: ' + String(sequence.pagination.returned) +
        (sequence.pagination.truncated ? ' (partial page)' : '') +
        '. Read-only; Vizpex editing is not connected.';
    }
    child.on('error', finish);
    child.on('close', finish);
  });
}());
