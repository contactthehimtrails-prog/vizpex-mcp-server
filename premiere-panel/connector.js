(function () {
  'use strict';
  var button = document.getElementById('check-connector');
  var status = document.getElementById('connector-status');
  var detail = document.getElementById('detail');
  button.addEventListener('click', function () {
    var config = window.VIZPEX_PANEL_CONFIG;
    var nodeRequire = null;
    if (typeof require === 'function') nodeRequire = require;
    else if (window.cep_node && typeof window.cep_node.require === 'function') nodeRequire = window.cep_node.require;
    if (!config || !nodeRequire || typeof config.node !== 'string' || typeof config.statusHelper !== 'string') {
      status.textContent = 'Unavailable';
      detail.textContent = 'Install the panel and a supported Premiere connector first.';
      return;
    }
    var child;
    try {
      var env = Object.assign({}, nodeRequire('process').env);
      if (typeof config.connectorDirectory === 'string' && config.connectorDirectory) {
        var delimiter = nodeRequire('path').delimiter;
        env.PATH = config.connectorDirectory + delimiter + (env.PATH || '');
      }
      child = nodeRequire('child_process').spawn(config.node, [config.statusHelper], {
        shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: env
      });
    } catch {
      status.textContent = 'Unavailable';
      return;
    }
    button.disabled = true;
    status.textContent = 'Checking…';
    var done = false;
    var output = '';
    var timer = setTimeout(function () { if (!done) child.kill(); }, 25000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', function (chunk) {
      output += chunk;
      if (output.length > 16384) child.kill();
    });
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      button.disabled = false;
      var result;
      try { result = JSON.parse(output); } catch { result = null; }
      if (result && result.ok === true && result.scope === 'read-only-first-run' && result.editing_bridge === false) {
        status.textContent = 'Verified (read-only)';
        status.className = 'value ready';
        detail.textContent = 'The separate installed connector answered. Vizpex editing is not connected.';
      } else {
        status.textContent = 'Not verified';
        status.className = 'value error';
        detail.textContent = 'The installed connector could not verify an open Premiere project and sequence.';
      }
    }
    child.on('error', finish);
    child.on('close', finish);
  });
}());
