// Shared theme family & day/night resolution for index, menu and overlay windows.
// Plain script (no module syntax) — loaded before index.js, menu.js and overlay.js.
(function () {
  const SOTTO_FAMILIES = {
    marshmallow: { light: "light", dark: "dark" },
    norse: { light: "fjord-morning", dark: "night-flight" },
    bestiary: { light: "bestiary-day", dark: "bestiary-night" },
    forge: { light: "forge-day", dark: "forge" },
  };

  const SOTTO_NIGHT_THEMES = Object.values(SOTTO_FAMILIES).map((f) => f.dark);
  const VALID_MODES = new Set(["light", "dark", "system"]);

  let currentMode = "system";
  let currentFamily = "marshmallow";

  const mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function sottoIsNightTheme(themeId) {
    return SOTTO_NIGHT_THEMES.includes(themeId);
  }

  // Accepts either (mode, family) or a { mode, family } payload (or bare string mode).
  function sottoApplyTheme(modeOrPayload, family) {
    let mode = modeOrPayload;
    let fam = family;
    if (modeOrPayload && typeof modeOrPayload === "object") {
      mode = modeOrPayload.mode;
      fam = modeOrPayload.family;
    }
    if (typeof mode === "string" && VALID_MODES.has(mode)) {
      currentMode = mode;
    }
    if (typeof fam === "string" && Object.prototype.hasOwnProperty.call(SOTTO_FAMILIES, fam)) {
      currentFamily = fam;
    }

    const isDark = currentMode === "dark" || (currentMode === "system" && !!(mq && mq.matches));
    const pair = SOTTO_FAMILIES[currentFamily] || SOTTO_FAMILIES.marshmallow;
    const resolved = isDark ? pair.dark : pair.light;
    document.documentElement.dataset.theme = resolved;

    if (typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent("sotto-theme-applied", {
        detail: { mode: currentMode, family: currentFamily, resolved, dark: isDark },
      }));
    }
    return resolved;
  }

  function sottoGetThemeState() {
    return {
      mode: currentMode,
      family: currentFamily,
      resolved: document.documentElement.dataset.theme || "",
    };
  }

  if (mq && mq.addEventListener) {
    mq.addEventListener("change", () => {
      if (currentMode === "system") {
        sottoApplyTheme(currentMode, currentFamily);
      }
    });
  }

  window.SOTTO_FAMILIES = SOTTO_FAMILIES;
  window.SOTTO_NIGHT_THEMES = SOTTO_NIGHT_THEMES;
  window.sottoIsNightTheme = sottoIsNightTheme;
  window.sottoApplyTheme = sottoApplyTheme;
  window.sottoGetThemeState = sottoGetThemeState;
})();
