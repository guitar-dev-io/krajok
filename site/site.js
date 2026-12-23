  // language: Thai unless the visitor chose English, or the browser is not Thai
  const root = document.documentElement;
  const setLang = l => {
    root.dataset.lang = l; root.lang = l;
    document.querySelectorAll('.lang button').forEach(b => b.setAttribute('aria-pressed', b.dataset.set === l));
    try { localStorage.setItem('kajok-lang', l) } catch {}
  };
  let saved = null; try { saved = localStorage.getItem('kajok-lang') } catch {}
  setLang(saved || ((navigator.language || 'th').toLowerCase().startsWith('th') ? 'th' : 'en'));
  document.querySelectorAll('.lang button').forEach(b => b.addEventListener('click', () => setLang(b.dataset.set)));

  // the download button points at this computer's file of the latest release; the release page otherwise
  const repo = 'guitar-dev-io/krajok';
  const ua = navigator.userAgent, isWin = /Windows/.test(ua), isMac = /Macintosh|Mac OS X/.test(ua);
  fetch(`https://api.github.com/repos/${repo}/releases/latest`).then(r => r.ok ? r.json() : null).then(rel => {
    if (!rel) return;
    // Kajok-Tauri-….zip is there too: the trial of the next one, not what this page gives
    const asset = re => (rel.assets || []).find(a => re.test(a.name));
    const arm = asset(/^Krajok-.*mac-arm64\.zip$/), intel = asset(/^Krajok-.*mac-x64\.zip$/), win = asset(/^Krajok-.*windows-x64\.zip$/);
    const v = rel.tag_name.replace(/^v/, '');
    const pick = isWin ? [win, 'Windows'] : isMac ? [arm, 'Mac'] : [null];
    document.querySelectorAll('[data-get]').forEach(g => {
      const btn = g.querySelector('[data-primary]');
      if (pick[0]) {
        btn.href = pick[0].browser_download_url;
        btn.querySelector('[data-label]').innerHTML = `<span lang="th">ดาวน์โหลดสำหรับ ${pick[1]}</span><span lang="en">Download for ${pick[1]}</span>`;
      }
      const links = [arm && [arm, 'Mac Apple silicon'], intel && [intel, 'Mac Intel'], win && [win, 'Windows']].filter(Boolean)
        .filter(([a]) => a !== pick[0]).map(([a, n]) => `<a href="${a.browser_download_url}">${n}</a>`);
      const o = g.querySelector('[data-others]');
      if (o && links.length) o.innerHTML = `<span lang="th">หรือ</span><span lang="en">or</span> ${links.join(', ')}`;
    });
    document.querySelectorAll('[data-version]').forEach(p => p.innerHTML =
      `<span lang="th">รุ่น ${v} ฟรีและโอเพนซอร์ส (MIT) รุ่นทดลอง</span><span lang="en">Version ${v}. Free and open source (MIT). Early release.</span>`);
  }).catch(() => {});
