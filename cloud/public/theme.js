// Runs before the page draws, so the darker night mode never flashes the default.
if (localStorage.theme === "night") document.documentElement.dataset.theme = "night";
