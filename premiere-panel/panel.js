(function () {
  'use strict';
  // This is a fixed, read-only host query. No client-supplied script is executed.
  var query = '(function(){try{var p=app.project;return "VIZPEX_STATUS|"+(p?"1":"0")+"|"+(p&&p.activeSequence?"1":"0");}catch(e){return "VIZPEX_ERROR";}}())';
  var SERVER_URL = 'http://127.0.0.1:8787/health';
  var button = document.getElementById('check');
  var host = document.getElementById('host-status');
  var project = document.getElementById('project-status');
  var sequence = document.getElementById('sequence-status');
  var server = document.getElementById('server-status');
  var detail = document.getElementById('detail');
  function setStatus(element, text, state) {
    element.textContent = text;
    element.className = 'value ' + state;
  }
  function handleHealth(status, body) {
    var ok = false;
    if (status >= 200 && status < 300) {
      try { var json = JSON.parse(body); ok = json && json.ok === true && json.name === '@vizpex/mcp-server'; } catch { ok = false; }
    }
    if (ok) setStatus(server, 'Responding (not a bridge)', 'ready');
    else setStatus(server, 'Not verified', 'error');
  }
  function checkBridge() {
    setStatus(server, 'Checking...', '');
    var xhr;
    try {
      xhr = new XMLHttpRequest();
      xhr.open('GET', SERVER_URL, true);
      xhr.timeout = 3000;
      xhr.onload = function () { handleHealth(xhr.status, xhr.responseText); };
      xhr.onerror = function () { checkBridgeNode(); };
      xhr.ontimeout = function () { setStatus(server, 'Not reachable', 'error'); };
      xhr.send();
    } catch {
      checkBridgeNode();
    }
  }
  function checkBridgeNode() {
    var nodeRequire = null;
    try {
      if (typeof require === 'function') nodeRequire = require;
      else if (window.cep_node && typeof window.cep_node.require === 'function') nodeRequire = window.cep_node.require;
    } catch { nodeRequire = null; }
    if (!nodeRequire) { setStatus(server, 'Not reachable', 'error'); return; }
    var http;
    try { http = nodeRequire('http'); } catch { setStatus(server, 'Not reachable', 'error'); return; }
    var req = http.get(SERVER_URL, function (res) {
      var body = '';
      res.setEncoding('utf8');
      res.on('data', function (chunk) {
        body += chunk;
        if (body.length > 16384) req.destroy();
      });
      res.on('end', function () { handleHealth(res.statusCode, body); });
    });
    req.setTimeout(3000, function () { req.destroy(); });
    req.on('error', function () { setStatus(server, 'Not reachable', 'error'); });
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
    checkBridge();
  });
  checkHost();
  checkBridge();
}());
