/** The fixed, data-independent client: selections and safe DOM construction only. */
export const CLIENT_SCRIPT = `(function () {
  var data = JSON.parse(document.getElementById('tabane-data').textContent);
  var range = '30', group = 'env';
  function build(node, inSvg) {
    var tag = node[0], attrs = node[1], content = node[2];
    var svg = inSvg || tag === 'svg';
    var element = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
    if (attrs && typeof attrs === 'object' && !Array.isArray(attrs)) {
      Object.entries(attrs).forEach(function (entry) { element.setAttribute(entry[0], String(entry[1])); });
    } else content = attrs;
    if (typeof content === 'string') element.textContent = content;
    else if (content) content.forEach(function (child) { element.appendChild(build(child, svg)); });
    return element;
  }
  function replace(id, tree) {
    document.getElementById(id).replaceChildren(build(tree, false));
  }
  var barsTip = document.getElementById('bars-tip');
  var barsHint = barsTip.textContent;
  function drawBars() {
    var selected = data.ranges[range];
    replace('bars', selected.charts[group].bars);
    replace('bars-legend', selected.charts[group].legend);
    document.getElementById('bars-title').textContent = selected.title;
    barsTip.textContent = barsHint;
  }
  function controls(attribute, select) {
    var buttons = document.querySelectorAll('[' + attribute + ']');
    buttons.forEach(function (button) {
      button.addEventListener('click', function () {
        if (button.getAttribute('aria-pressed') === 'true') return;
        buttons.forEach(function (item) { item.setAttribute('aria-pressed', String(item === button)); });
        select(button.getAttribute(attribute), button);
      });
    });
  }
  controls('data-range', function (value) {
    range = value;
    var selected = data.ranges[range];
    ['matrix', 'kpis', 'share'].forEach(function (id) { replace(id, selected[id]); });
    if (selected.workspaces) replace('herdr-workspaces', selected.workspaces);
    drawBars();
  });
  controls('data-group', function (value) {
    group = value;
    drawBars();
  });
  controls('data-source-filter', function (value, button) {
    var all = button.hasAttribute('data-filter-all');
    document.querySelectorAll('#limits [data-source]').forEach(function (tile) {
      tile.hidden = !all && tile.getAttribute('data-source') !== value;
    });
  });
  ['bars', 'cycles', 'cal'].forEach(function (id) {
    var chart = document.getElementById(id);
    var readout = document.getElementById(id + '-tip');
    function show(event) {
      var item = event.target.closest('[data-tip]');
      var title = item && item.firstElementChild;
      if (title && readout.textContent !== title.textContent) readout.textContent = title.textContent;
    }
    ['mouseover', 'focusin', 'click'].forEach(function (type) { chart.addEventListener(type, show); });
  });
  document.getElementById('theme').addEventListener('click', function () {
    var root = document.documentElement;
    var current = root.getAttribute('data-theme');
    var dark = current ? current === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.setAttribute('data-theme', dark ? 'light' : 'dark');
  });
})();`;
