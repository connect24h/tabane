import { LAYOUT_SCRIPT, LAYOUT_STORAGE_KEY } from './layout.ts';

/**
 * The fixed, data-independent client: selections, safe DOM construction and the browser-only panel layout.
 * The layout is the only state it keeps, under one localStorage key; ledger values are never stored.
 */
export const CLIENT_SCRIPT = `${LAYOUT_SCRIPT}
(function () {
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
  var panelsRoot = document.getElementById('panels');
  if (panelsRoot && panelsRoot.querySelectorAll) arrange(panelsRoot);
  function arrange(grid) {
    var L = tabaneLayout, KEY = '${LAYOUT_STORAGE_KEY}';
    var live = document.getElementById('layout-live');
    var resetButton = document.getElementById('layout-reset');
    var elements = {}, specs = [];
    Array.prototype.forEach.call(grid.children, function (element) {
      var id = element.getAttribute('data-panel');
      if (!id || elements[id]) return;
      elements[id] = element;
      specs.push({ id: id, def: Number(element.getAttribute('data-span')), min: Number(element.getAttribute('data-span-min')) });
    });
    function store() {
      try { return window.localStorage; } catch (error) { return null; }
    }
    function read() {
      try { var storage = store(); return storage ? storage.getItem(KEY) : null; } catch (error) { return null; }
    }
    function write() {
      try {
        var storage = store();
        if (!storage) return;
        if (L.isDefault(layout, specs)) storage.removeItem(KEY);
        else storage.setItem(KEY, L.serializeLayout(layout, specs));
      } catch (error) { /* Private modes may refuse storage; the layout then lasts until reload. */ }
    }
    var layout = L.parseLayout(read(), specs);
    function name(id) { return elements[id].getAttribute('data-label') || id; }
    function template(kind, values) {
      var text = live ? live.getAttribute('data-' + kind) || '' : '';
      return text.replace(/\\{(\\w+)\\}/g, function (match, key) {
        return Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : '';
      });
    }
    function say(kind, id) {
      if (!live) return;
      live.textContent = template(kind, id ? {
        panel: name(id), pos: layout.order.indexOf(id) + 1, n: layout.order.length, span: layout.spans[id]
      } : {});
    }
    function reduced() {
      return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    function duration() { return reduced() ? 0 : 200; }
    function box(element) {
      var rect = element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
    }
    function put(element, before) {
      // moveBefore keeps focus on a moved panel where supported; insertBefore is the fallback.
      if (typeof grid.moveBefore === 'function') {
        try { grid.moveBefore(element, before); return; } catch (error) { /* fall through */ }
      }
      grid.insertBefore(element, before);
    }
    function setSpan(id, span) {
      layout.spans[id] = span;
      var element = elements[id];
      element.style.setProperty('--span', String(span));
      var handle = element.querySelector(':scope > [data-resize]');
      if (handle) {
        handle.setAttribute('aria-valuenow', String(span));
        handle.setAttribute('aria-valuetext', template('width', { panel: name(id), span: span }));
      }
    }
    function apply() {
      for (var i = layout.order.length - 1, next = null; i >= 0; i--) {
        var element = elements[layout.order[i]];
        if (element.nextElementSibling !== next || element.parentNode !== grid) put(element, next);
        next = element;
      }
      specs.forEach(function (spec) { setSpan(spec.id, layout.spans[spec.id]); });
      if (resetButton) resetButton.disabled = L.isDefault(layout, specs);
    }
    function commit() {
      write();
      if (resetButton) resetButton.disabled = L.isDefault(layout, specs);
    }
    apply();

    var drag = null, keyboard = null, line = null, frame = 0;
    function begin(state) {
      var element = state.element, rect = box(element);
      var placeholder = document.createElement('div');
      placeholder.className = 'panel-placeholder';
      placeholder.setAttribute('aria-hidden', 'true');
      placeholder.style.setProperty('--span', String(layout.spans[state.id]));
      placeholder.style.height = rect.height + 'px';
      grid.insertBefore(placeholder, element);
      state.placeholder = placeholder;
      state.origin = rect;
      state.active = true;
      element.style.left = rect.left + 'px';
      element.style.top = rect.top + 'px';
      element.style.width = rect.width + 'px';
      element.style.height = rect.height + 'px';
      element.classList.add('lifted');
      document.body.classList.add('dragging');
      line = document.createElement('div');
      line.className = 'drop-line';
      line.hidden = true;
      document.body.appendChild(line);
    }
    function aim(state) {
      var area = box(grid), point = { x: state.x, y: state.y };
      state.target = null;
      line.hidden = true;
      if (!L.inside(area, point, 32)) return;
      var rects = layout.order.filter(function (id) { return id !== state.id; }).map(function (id) { return box(elements[id]); });
      var hit = L.insertionIndex(rects, point, area.width);
      state.target = hit.index;
      if (hit.ref < 0) return;
      var ref = rects[hit.ref], half = 8;
      if (hit.axis === 'y') {
        line.style.left = ref.left + 'px';
        line.style.width = ref.width + 'px';
        line.style.top = (hit.side === 'before' ? ref.top - half : ref.bottom + half) - 1.5 + 'px';
        line.style.height = '3px';
      } else {
        line.style.left = (hit.side === 'before' ? ref.left - half : ref.right + half) - 1.5 + 'px';
        line.style.width = '3px';
        line.style.top = ref.top + 'px';
        line.style.height = ref.height + 'px';
      }
      line.hidden = false;
    }
    function follow(state) {
      var dx = state.x - state.startX, dy = state.y - state.startY;
      state.element.style.transform = 'translate(' + dx + 'px,' + dy + 'px)' + (reduced() ? '' : ' scale(1.015)');
      aim(state);
      var top = 96, bottom = window.innerHeight - 64;
      state.speed = state.y < top ? -Math.ceil((top - state.y) / 4) : state.y > bottom ? Math.ceil((state.y - bottom) / 4) : 0;
      if (state.speed && !frame) frame = requestAnimationFrame(scroll);
    }
    function scroll() {
      frame = 0;
      if (!drag || !drag.active || !drag.speed) return;
      window.scrollBy(0, drag.speed);
      aim(drag);
      frame = requestAnimationFrame(scroll);
    }
    function release(element, placeholder) {
      element.classList.remove('lifted');
      ['left', 'top', 'width', 'height', 'transform'].forEach(function (property) { element.style.removeProperty(property); });
      if (placeholder && placeholder.parentNode) placeholder.parentNode.removeChild(placeholder);
    }
    function settle(element, visual) {
      var now = box(element), dx = visual.left - now.left, dy = visual.top - now.top;
      if (!duration() || (!dx && !dy)) return;
      element.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
      element.getBoundingClientRect();
      element.classList.add('settling');
      element.style.transform = '';
      setTimeout(function () { element.classList.remove('settling'); }, duration());
    }
    function finish(cancelled) {
      var state = drag;
      drag = null;
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      if (!state || !state.active) return;
      if (line && line.parentNode) line.parentNode.removeChild(line);
      line = null;
      document.body.classList.remove('dragging');
      var element = state.element, from = layout.order.indexOf(state.id);
      var index = cancelled ? null : state.target;
      if (index !== null && index !== from) {
        var visual = box(element);
        release(element, state.placeholder);
        layout.order = L.moveItem(layout.order, state.id, index);
        apply();
        commit();
        settle(element, visual);
        say('dropped', state.id);
        return;
      }
      // Dropped outside the panels, cancelled, or in place: fly back to the placeholder first.
      var home = box(state.placeholder);
      element.classList.add('returning');
      element.style.transform = 'translate(' + (home.left - state.origin.left) + 'px,' + (home.top - state.origin.top) + 'px)';
      setTimeout(function () {
        element.classList.remove('returning');
        release(element, state.placeholder);
      }, duration());
      if (index === null) say('cancelled', state.id);
    }
    function grab(id, element, grip) {
      grip.addEventListener('pointerdown', function (event) {
        if (event.button !== 0 || drag || keyboard || element.classList.contains('returning')) return;
        event.preventDefault();
        try { grip.setPointerCapture(event.pointerId); } catch (error) { /* synthetic events */ }
        drag = { id: id, element: element, grip: grip, pointer: event.pointerId, startX: event.clientX, startY: event.clientY,
          x: event.clientX, y: event.clientY, active: false, target: null, speed: 0 };
      });
      grip.addEventListener('pointermove', function (event) {
        if (!drag || drag.grip !== grip || event.pointerId !== drag.pointer) return;
        drag.x = event.clientX;
        drag.y = event.clientY;
        if (!drag.active) {
          if (Math.abs(drag.x - drag.startX) + Math.abs(drag.y - drag.startY) < 5) return;
          begin(drag);
        }
        follow(drag);
      });
      grip.addEventListener('pointerup', function (event) {
        if (drag && drag.grip === grip && event.pointerId === drag.pointer) finish(false);
      });
      ['pointercancel', 'lostpointercapture'].forEach(function (type) {
        grip.addEventListener(type, function () { if (drag && drag.grip === grip) finish(true); });
      });
      grip.addEventListener('keydown', function (event) {
        var key = event.key;
        if (!keyboard) {
          if ((key === ' ' || key === 'Enter') && !drag) {
            event.preventDefault();
            keyboard = { id: id, element: element, grip: grip, from: layout.order.slice() };
            element.classList.add('kbd-lifted');
            grip.setAttribute('aria-pressed', 'true');
            say('picked', id);
          }
          return;
        }
        if (keyboard.id !== id) return;
        var at = layout.order.indexOf(id), last = layout.order.length - 1, to = at;
        if (key === 'ArrowUp' || key === 'ArrowLeft') to = at - 1;
        else if (key === 'ArrowDown' || key === 'ArrowRight') to = at + 1;
        else if (key === 'Home') to = 0;
        else if (key === 'End') to = last;
        else if (key === ' ' || key === 'Enter') { event.preventDefault(); drop(true, true); return; }
        else if (key === 'Escape') { event.preventDefault(); drop(false, true); return; }
        else return;
        event.preventDefault();
        if (to < 0 || to > last || to === at) return;
        layout.order = L.moveItem(layout.order, id, to);
        apply();
        if (document.activeElement !== grip) grip.focus();
        element.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
        say('moved', id);
      });
      grip.addEventListener('blur', function () {
        // A move can blur the grip for a moment; only leaving it for real cancels the keyboard move.
        setTimeout(function () {
          if (keyboard && keyboard.id === id && document.activeElement !== grip) drop(false, false);
        }, 0);
      });
    }
    function drop(keep, refocus) {
      var state = keyboard;
      keyboard = null;
      state.element.classList.remove('kbd-lifted');
      state.grip.removeAttribute('aria-pressed');
      if (keep) {
        commit();
        say('dropped', state.id);
        return;
      }
      layout.order = state.from;
      apply();
      if (refocus && document.activeElement !== state.grip) state.grip.focus();
      say('cancelled', state.id);
    }
    function resize(spec, element, handle) {
      var sizing = null;
      function show() {
        sizing.badge.textContent = template('size', { span: layout.spans[spec.id], px: Math.round(box(element).width) });
      }
      handle.addEventListener('pointerdown', function (event) {
        if (event.button !== 0 || drag || keyboard) return;
        event.preventDefault();
        try { handle.setPointerCapture(event.pointerId); } catch (error) { /* synthetic events */ }
        var style = getComputedStyle(grid), gap = parseFloat(style.columnGap) || 16, width = box(grid).width;
        sizing = { pointer: event.pointerId, left: box(element).left, gap: gap, track: (width - gap * 11) / 12,
          badge: document.createElement('span') };
        sizing.badge.className = 'size-badge';
        sizing.badge.setAttribute('aria-hidden', 'true');
        element.appendChild(sizing.badge);
        element.classList.add('resizing');
        document.body.classList.add('dragging');
        show();
      });
      handle.addEventListener('pointermove', function (event) {
        if (!sizing || event.pointerId !== sizing.pointer) return;
        var span = L.spanFromWidth(event.clientX - sizing.left, sizing.track, sizing.gap, spec.min);
        if (span !== layout.spans[spec.id]) setSpan(spec.id, span);
        show();
      });
      function stop() {
        if (!sizing) return;
        if (sizing.badge.parentNode) sizing.badge.parentNode.removeChild(sizing.badge);
        sizing = null;
        element.classList.remove('resizing');
        document.body.classList.remove('dragging');
        commit();
        say('width', spec.id);
      }
      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (type) { handle.addEventListener(type, stop); });
      handle.addEventListener('keydown', function (event) {
        var key = event.key, span = layout.spans[spec.id], next = span;
        if (key === 'ArrowLeft' || key === 'ArrowDown') next = span - 1;
        else if (key === 'ArrowRight' || key === 'ArrowUp') next = span + 1;
        else if (key === 'Home') next = spec.min;
        else if (key === 'End') next = 12;
        else return;
        event.preventDefault();
        next = Math.max(spec.min, Math.min(12, next));
        if (next === span) return;
        setSpan(spec.id, next);
        commit();
        say('width', spec.id);
      });
    }
    specs.forEach(function (spec) {
      var element = elements[spec.id];
      var grip = element.querySelector(':scope > .panel-head > [data-grip]');
      var handle = element.querySelector(':scope > [data-resize]');
      if (grip) grab(spec.id, element, grip);
      if (handle) resize(spec, element, handle);
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && drag && drag.active) { event.preventDefault(); finish(true); }
    });
    if (resetButton) resetButton.addEventListener('click', function () {
      if (drag || keyboard) return;
      layout = L.defaultLayout(specs);
      apply();
      write();
      say('reset');
    });
  }
})();`;
