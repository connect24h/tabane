/** The exact inline script text shared by rendering and the CSP hash. */
export const TOGGLE_SCRIPT = `document.querySelectorAll('[data-chart]').forEach(function(button) {
  button.addEventListener('click', function() {
    var monthly = button.getAttribute('data-chart') === 'monthly';
    document.getElementById('daily-chart').hidden = monthly;
    document.getElementById('monthly-chart').hidden = !monthly;
    document.querySelectorAll('[data-chart]').forEach(function(item) {
      item.setAttribute('aria-pressed', String(item === button));
    });
  });
});`;
