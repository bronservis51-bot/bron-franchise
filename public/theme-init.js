// This same-origin script runs before the page styles can paint.
try {
  if (localStorage.getItem('bron.appearance.theme') === 'dark') {
    document.documentElement.dataset.theme = 'dark';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#171b24');
  }
} catch { /* The HTML light default also works when storage is unavailable. */ }
