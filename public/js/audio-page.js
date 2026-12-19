/* Page « Audio du live » : joue uniquement le son (alertes, voix, musique).
   Utile comme seconde source navigateur (OBS / TikTok LIVE Studio) quand on
   veut capturer le son séparément de l'image de l'overlay. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const nf = new Intl.NumberFormat('fr-FR');
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  const musicPlayer = window.LiveMusic
    ? new window.LiveMusic.Player({
        container: $('musicLayer'),
        onNowPlaying: (now) => {
          const trEl = $('audioTrack');
          if (!trEl) return;
          trEl.textContent = now && now.active && now.title
            ? now.title + (now.artist ? ' — ' + now.artist : '')
            : '—';
        },
      })
    : null;

  let state = null;
  let lastSync = null;
  let lastRev = 0;
  let handledEvents = new Set();
  let eventsInitialized = false;
  let revealKey = null;
  let handledRequests = new Set();
  let pollTimer = null;

  function renderAudioState(st) {
    const s = st || (window.LiveAudio && window.LiveAudio.getState
      ? window.LiveAudio.getState()
      : { unlocked: false, supported: false });
    if (!s) return;
    const unlocked = !!s.unlocked;
    const supported = s.supported !== false;
    const orb = $('audioOrb');
    if (orb) {
      orb.textContent = !supported ? '🔇' : unlocked ? '🔊' : '🔈';
      orb.classList.toggle('on', unlocked);
      orb.classList.toggle('pulse', unlocked);
    }
    const btn = $('audioUnlockBtn');
    if (btn) {
      btn.disabled = unlocked || !supported;
      btn.textContent = unlocked ? '✓ Son actif' : '🔊 Activer le son';
    }
    const title = $('audioTitle');
    if (title) title.textContent = unlocked ? 'Le son est actif' : 'Active le son du live';
    const desc = $('audioStatusText');
    if (desc) {
      desc.textContent = !supported
        ? 'Ce navigateur ne prend pas en charge le moteur audio.'
        : unlocked
          ? 'Les alertes, la voix et la musique sont prêtes à être diffusées.'
          : 'Clique sur « Activer le son » pour autoriser la lecture automatique.';
    }
  }

  function applyState(st) {
    const rev = Number(st && st.rev) || 0;
    if (lastRev > 0 && rev < lastRev) return;
    if (rev > lastRev) lastRev = rev;
    if (st && st.sync) lastSync = st.sync;
    state = st;

    const settings = st.settings || {};
    if (window.LiveAudio) {
      window.LiveAudio.setMix({
        master: typeof settings.masterVolume === 'number' ? settings.masterVolume : 0.85,
        alerts: typeof settings.alertsVolume === 'number' ? settings.alertsVolume : 1,
        voice: typeof settings.voiceVolume === 'number' ? settings.voiceVolume : 1,
      });
    }
    if (musicPlayer) {
      musicPlayer.apply({
        ...((settings.music) || {}),
        master: typeof settings.masterVolume === 'number' ? settings.masterVolume : 1,
      });
    }

    // Choix de musique d'un viewer : rattrapage identique à l'overlay.
    const activeReq = st.activeMusicRequest;
    if (activeReq && activeReq.status === 'playing' && activeReq.videoId) {
      const age = Date.now() - (Number(activeReq.at) || 0);
      if (age >= -5000 && age < 30000 && !handledRequests.has(activeReq.id)) {
        handledRequests.add(activeReq.id);
        if (musicPlayer) {
          const user = activeReq.user || {};
          musicPlayer.playRequest({
            id: activeReq.id,
            videoId: activeReq.videoId,
            title: activeReq.title,
            author: activeReq.author,
            requestedBy: user.nickname || user.uniqueId || '',
          });
        }
      }
    }

    // Événements : alertes cadeaux + musique choisie.
    const events = Array.isArray(st.events) ? st.events : [];
    if (!eventsInitialized) {
      eventsInitialized = true;
      for (const e of events) { if (e && e.id) handledEvents.add(e.id); }
    } else {
      for (const e of events) {
        if (!e || !e.id || handledEvents.has(e.id)) continue;
        handledEvents.add(e.id);
        if (handledEvents.size > 200) {
          const first = handledEvents.values().next().value;
          if (first !== undefined) handledEvents.delete(first);
        }
        if (e.type === 'gift' && window.LiveAudio) {
          window.LiveAudio.play('gift', Number(e.tier) || 0, st.sounds);
        } else if (e.type === 'musicPlay' && e.request && musicPlayer) {
          const req = e.request;
          const user = req.user || {};
          musicPlayer.playRequest({
            id: req.id,
            videoId: req.videoId,
            title: req.title,
            author: req.author,
            requestedBy: user.nickname || user.uniqueId || '',
          });
        }
      }
    }

    // Révélation : fanfare + annonce vocale, une seule fois par manche.
    const cur = st.current;
    if (st.phase === 'revealed' && cur) {
      const key = (st.round || 0) + ':' + (cur.id || '');
      if (revealKey !== key) {
        revealKey = key;
        if (window.LiveAudio) {
          window.LiveAudio.unlock();
          if (st.sounds) window.LiveAudio.play('win', 0, st.sounds);
          const master = typeof settings.masterVolume === 'number' ? settings.masterVolume : 0.85;
          const voice = typeof settings.voiceVolume === 'number' ? settings.voiceVolume : 1;
          if (cur.name && master > 0 && voice > 0) {
            const name = cur.name;
            setTimeout(() => {
              try { window.LiveAudio.speak(`La réponse était : ${name}.`); } catch { /* ignore */ }
            }, 550);
          }
        }
      }
    } else if (st.phase === 'playing') {
      revealKey = null;
    }
  }

  async function poll() {
    try {
      const res = await fetch('/api/state?role=overlay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-dtl-role': 'overlay' },
        cache: 'no-store',
        body: JSON.stringify({ role: 'overlay', sync: lastSync || null }),
      });
      if (res.ok) applyState(await res.json());
    } catch { /* réessaie au prochain tick */ }
  }

  function start() {
    if (window.LiveAudio && typeof window.LiveAudio.onChange === 'function') {
      window.LiveAudio.onChange(renderAudioState);
    } else {
      renderAudioState({ unlocked: false, supported: false });
    }
    const unlock = () => { if (window.LiveAudio) window.LiveAudio.unlock(); };
    const btn = $('audioUnlockBtn');
    if (btn) btn.addEventListener('click', unlock);
    const tAlert = $('audioTestBtn');
    if (tAlert) tAlert.addEventListener('click', () => {
      unlock();
      if (window.LiveAudio && state && state.sounds) window.LiveAudio.play('win', 0, state.sounds);
      else if (window.LiveAudio) window.LiveAudio.testMelody();
    });
    const tVoice = $('audioVoiceBtn');
    if (tVoice) tVoice.addEventListener('click', () => {
      unlock();
      if (window.LiveAudio) window.LiveAudio.speak('Bonjour ! Le son du live fonctionne.');
    });
    const tMelody = $('audioMelodyBtn');
    if (tMelody) tMelody.addEventListener('click', () => {
      unlock();
      if (window.LiveAudio) window.LiveAudio.testMelody();
    });
    renderAudioState();
    if (musicPlayer) {
      musicPlayer.onStatus = (status) => {
        const stEl = $('audioMusicState');
        const trEl = $('audioTrack');
        if (stEl) {
          stEl.textContent = status.message || status.state;
          stEl.className = status.state === 'playing' ? 'ok' : status.state === 'error' ? 'err' : '';
        }
        if (trEl) {
          const now = musicPlayer.getNowPlaying ? musicPlayer.getNowPlaying() : null;
          trEl.textContent = now && now.active && now.title
            ? now.title + (now.artist ? ' — ' + now.artist : '')
            : (musicPlayer._sourceLabel && musicPlayer._sourceLabel()) || '—';
        }
      };
    }
    poll();
    pollTimer = setInterval(poll, 700);
  }

  // Le tick de progression n'est pas nécessaire ici : on ne joue que le son.
  window.addEventListener('beforeunload', () => {
    if (pollTimer) clearInterval(pollTimer);
    if (musicPlayer) { try { musicPlayer.destroy(); } catch { /* ignore */ } }
  });

  start();
})();
