/**
 * Premium design system interactions for the classic Jinja pages.
 * - accessible mobile navigation drawer
 * - closes on overlay click, link click, or Escape
 */
(function () {
  'use strict';

  const sidebar = document.getElementById('appSidebar');
  const toggle = document.getElementById('appMenuToggle');
  const overlay = document.getElementById('appSidebarOverlay');
  if (!sidebar || !toggle) return;

  function setOpen(open) {
    sidebar.classList.toggle('is-open', open);
    overlay?.classList.toggle('is-visible', open);
    toggle.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('nav-open', open);
  }

  toggle.addEventListener('click', function () {
    setOpen(!sidebar.classList.contains('is-open'));
  });
  overlay?.addEventListener('click', function () {
    setOpen(false);
  });
  sidebar.querySelectorAll('a').forEach(function (link) {
    link.addEventListener('click', function () {
      setOpen(false);
    });
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && sidebar.classList.contains('is-open')) {
      setOpen(false);
      toggle.focus();
    }
  });
})();
