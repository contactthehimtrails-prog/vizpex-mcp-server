(function () {
  'use strict';
  var provider = document.getElementById('ai-provider');
  var model = document.getElementById('ai-model');
  var key = document.getElementById('ai-key');
  var prompt = document.getElementById('ai-prompt');
  var send = document.getElementById('ai-send');
  var transcript = document.getElementById('ai-transcript');
  var status = document.getElementById('ai-status');
  var progress = document.getElementById('ai-progress');
  var activity = document.getElementById('activity-timeline');
  var messages = [];
  var running = false;

  function addActivity(text) {
    var item = document.createElement('li');
    item.textContent = new Date().toLocaleTimeString() + ' — ' + text;
    activity.appendChild(item);
    while (activity.children.length > 100) activity.removeChild(activity.firstChild);
  }

  function addMessage(role, content) {
    var item = document.createElement('p');
    var title = document.createElement('strong');
    title.textContent = role === 'user' ? 'You: ' : 'Assistant: ';
    item.appendChild(title);
    item.appendChild(document.createTextNode(content));
    transcript.appendChild(item);
  }

  send.addEventListener('click', function () {
    if (running) return;
    var text = prompt.value.trim();
    var selectedKey = key.value.trim();
    var selectedModel = model.value.trim();
    var config = window.VIZPEX_PANEL_CONFIG;
    if (!text || !selectedKey || !selectedModel) {
      status.textContent = 'Enter a model, API key and message.';
      return;
    }
    if (!config || typeof config.node !== 'string' || typeof config.helper !== 'string') {
      status.textContent = 'Install the panel from this package before using chat.';
      return;
    }
    var nodeRequire = null;
    if (typeof require === 'function') nodeRequire = require;
    else if (window.cep_node && typeof window.cep_node.require === 'function') nodeRequire = window.cep_node.require;
    if (!nodeRequire) {
      status.textContent = 'Node integration is unavailable in this Premiere panel.';
      return;
    }
    var candidate = messages.concat([{ role: 'user', content: text }]);
    if (candidate.length > 100 || JSON.stringify(candidate).length > 100000) {
      status.textContent = 'Conversation is too long. Reopen the panel to start a new chat.';
      return;
    }
    var child;
    try {
      child = nodeRequire('child_process').spawn(config.node, [config.helper], {
        shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
      });
    } catch {
      status.textContent = 'Could not start the local chat helper.';
      return;
    }
    running = true;
    send.disabled = true;
    progress.removeAttribute('value');
    status.textContent = 'Waiting for provider…';
    addActivity('AI request started; waiting for provider.');
    var output = '';
    var overflow = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', function (chunk) {
      output += chunk;
      if (output.length > 2000000) { overflow = true; child.kill(); }
    });
    child.on('error', function () {
      running = false;
      send.disabled = false;
      progress.value = 0;
      status.textContent = 'Could not start the local chat helper.';
      addActivity('AI request failed to start.');
    });
    child.on('close', function () {
      if (!running) return;
      running = false;
      send.disabled = false;
      var result;
      try { result = JSON.parse(output); } catch { result = null; }
      if (overflow || !result || result.ok !== true || typeof result.text !== 'string') {
        progress.value = 0;
        status.textContent = result && typeof result.message === 'string' ? result.message : 'AI request failed. Check the provider settings.';
        addActivity('AI request failed; no editing action was performed.');
        return;
      }
      progress.value = 100;
      messages = candidate.concat([{ role: 'assistant', content: result.text }]);
      addMessage('user', text);
      addMessage('assistant', result.text);
      prompt.value = '';
      status.textContent = 'Response received. Premiere editing is not connected.';
      addActivity('AI text response received; no Premiere edit was performed.');
    });
    child.stdin.on('error', function () { /* Child close reports failure. */ });
    child.stdin.end(JSON.stringify({ provider: provider.value, apiKey: selectedKey, model: selectedModel, messages: candidate }));
  });
}());
