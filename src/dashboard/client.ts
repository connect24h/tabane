/** The fixed, data-independent client: selections and safe DOM construction only. */
export const CLIENT_SCRIPT = `(function () {
  var data = JSON.parse(document.getElementById('tabane-data').textContent);
  var range = '30', group = 'env';
  function build(node, inSvg) {
    var svg = inSvg || node.tag === 'svg';
    var element = svg ? document.createElementNS('http://www.w3.org/2000/svg', node.tag) : document.createElement(node.tag);
    Object.entries(node.attrs).forEach(function (entry) { element.setAttribute(entry[0], String(entry[1])); });
    if (node.text !== undefined) element.textContent = node.text;
    else node.children.forEach(function (child) { element.appendChild(build(child, svg)); });
    return element;
  }
  function draw() {
    var selected = data.ranges[range];
    ['matrix', 'kpis', 'share'].forEach(function (id) {
      document.getElementById(id).replaceChildren(build(selected[id], false));
    });
    document.getElementById('bars').replaceChildren(build(selected.charts[group].bars, false));
    document.getElementById('bars-legend').replaceChildren(build(selected.charts[group].legend, false));
    document.getElementById('bars-title').textContent = selected.title;
  }
  function controls(selector, attribute, select) {
    document.querySelectorAll(selector).forEach(function (button) {
      button.addEventListener('click', function () {
        select(button.getAttribute(attribute));
        document.querySelectorAll(selector).forEach(function (item) { item.setAttribute('aria-pressed', String(item === button)); });
        draw();
      });
    });
  }
  controls('[data-range]', 'data-range', function (value) { range = value; });
  controls('[data-group]', 'data-group', function (value) { group = value; });
  document.getElementById('theme').addEventListener('click', function () {
    var root = document.documentElement;
    var current = root.getAttribute('data-theme');
    var dark = current ? current === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.setAttribute('data-theme', dark ? 'light' : 'dark');
  });
  draw();
})();`;
