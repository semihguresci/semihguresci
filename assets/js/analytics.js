(() => {
  const { measurementId, siteOrigin } = document.currentScript.dataset;
  if (!measurementId || window.location.origin !== siteOrigin) return;

  const panel = document.getElementById('analytics-consent');
  const title = document.getElementById('analytics-title');
  const preferences = document.getElementById('analytics-preferences');
  const storageKey = 'site-analytics-consent';
  const cookieLifetime = 180 * 24 * 60 * 60;
  const disableKey = `ga-disable-${measurementId}`;
  let temporaryChoice;
  let tagStarted = false;
  let lastPage;
  let expiryTimer;
  let openedFromFooter = false;

  function savedChoice() {
    if (temporaryChoice) return temporaryChoice.expiresAt > Date.now() ? temporaryChoice : null;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (Number.isFinite(saved?.expiresAt) && saved.expiresAt > Date.now()
        && ['granted', 'denied'].includes(saved.choice)) {
        return saved;
      }
    } catch {
      // Without browser storage, visitors can still choose for this page.
    }
    return null;
  }

  function recordPage() {
    if (window[disableKey]) return;
    // The address bar can change before the new content arrives. Only count
    // rendered pages and never forward arbitrary paths from the 404 page.
    const canonical = document.querySelector('link[rel="canonical"]');
    const page = canonical?.href || `${siteOrigin}/404.html`;
    if (page === lastPage) return;

    const fields = {
      page_location: page,
      page_title: document.title,
      page_referrer: lastPage || (document.referrer ? new URL(document.referrer).origin : ''),
    };
    // Keep automatically measured downloads and outbound clicks on this page.
    window.gtag('set', { ...fields });
    if (!lastPage && canonical && new URL(page).pathname === location.pathname) {
      // Preserve campaign attribution without sending the entire query string.
      const params = new URLSearchParams(location.search);
      const campaign = { utm_source: 'campaign_source', utm_medium: 'campaign_medium', utm_campaign: 'campaign_name' };
      for (const [param, field] of Object.entries(campaign)) {
        const value = params.get(param);
        if (value && /^[\w.-]{1,100}$/.test(value)) fields[field] = value;
      }
    }
    window.gtag('event', 'page_view', fields);
    lastPage = page;
  }

  function loadTag() {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('consent', 'default', {
      analytics_storage: 'denied',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
    });
    window.gtag('consent', 'update', { analytics_storage: 'granted' });
    // Set defaults before the tag initializes its destination.
    window.gtag('set', {
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      cookie_domain: 'none',
      cookie_flags: 'SameSite=Lax;Secure',
      cookie_expires: cookieLifetime,
      cookie_update: false,
    });
    window.gtag('js', new Date());
    window.gtag('config', measurementId, { send_page_view: false });
    const tag = document.createElement('script');
    tag.async = true;
    tag.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
    document.head.append(tag);
    tagStarted = true;
  }

  function showPreferences(show) {
    panel.hidden = !show;
    preferences.setAttribute('aria-expanded', String(show));
  }

  function applyChoice(saved) {
    clearTimeout(expiryTimer);
    if (saved) {
      // Long-lived tabs can outlast the choice. Browser timers cap at ~25 days.
      expiryTimer = setTimeout(() => applyChoice(savedChoice()),
        Math.min(saved.expiresAt - Date.now(), 2147483647));
    }
    if (saved?.choice === 'granted') {
      window[disableKey] = false;
      if (!tagStarted) loadTag();
      else if (!lastPage) window.gtag('consent', 'update', { analytics_storage: 'granted' });
      recordPage();
    } else {
      window[disableKey] = true;
      if (lastPage) window.gtag('consent', 'update', { analytics_storage: 'denied' });
      lastPage = undefined;
      const cookieNames = ['_ga', `_ga_${measurementId.slice(2)}`];
      for (const name of cookieNames) {
        const expire = `${name}=; Max-Age=0; Path=/; Secure; SameSite=Lax`;
        document.cookie = expire;
        document.cookie = `${expire}; Domain=${location.hostname}`;
      }
    }
    showPreferences(!saved);
  }

  preferences.addEventListener('click', () => {
    openedFromFooter = true;
    showPreferences(true);
    title.focus({ preventScroll: true });
  });

  for (const button of panel.querySelectorAll('[data-analytics-choice]')) {
    button.addEventListener('click', () => {
      const saved = {
        choice: button.dataset.analyticsChoice,
        expiresAt: Date.now() + cookieLifetime * 1000,
      };
      try {
        localStorage.setItem(storageKey, JSON.stringify(saved));
        temporaryChoice = undefined;
      } catch {
        temporaryChoice = saved;
      }
      applyChoice(saved);
      const returnFocus = openedFromFooter ? preferences : document.getElementById('main');
      returnFocus.focus({ preventScroll: true });
      openedFromFooter = false;
    });
  }

  window.addEventListener('site:page-change', recordPage);
  window.addEventListener('storage', event => {
    if (event.key === storageKey || event.key === null) applyChoice(savedChoice());
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) applyChoice(savedChoice());
  });

  preferences.hidden = false;
  applyChoice(savedChoice());
})();
