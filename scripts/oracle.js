#!/usr/bin/env node
'use strict';

// Assistant de déploiement TikTok Live Cloud sur VPS Oracle (ARM64 / Ubuntu).
// Aucune dépendance : Node.js + OpenSSH (ssh/scp) + tar.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const REMOTE_DIR_DEFAULT = '/tmp/tiktok-live-cloud-deploy';
const ENV_FILE_REMOTE = '/etc/tiktok-live-cloud/tiktok-live-cloud.env';
const ARCHIVE_ITEMS = [
  'server.js',
  'package.json',
  'package-lock.json',
  'lib',
  'public',
  'views',
  'deploy',
  'README.md',
  'LICENSE',
  '.env.example',
  'Dockerfile',
  'docker-compose.yml',
  '.dockerignore',
];
const VALUE_FLAGS = new Set(['key', 'ssh-port', 'domain', 'email', 'url', 'remote-dir']);

function help() {
  console.log(`
TikTok Live Cloud — assistant VPS Oracle

Commandes :
  doctor [--url https://live.example.com]
      Vérifie Node.js, les fichiers du projet, les outils de déploiement
      (ssh/scp/tar) et éventuellement la santé d'un serveur déjà déployé.

  secrets
      Génère un CLOUD_ADMIN_TOKEN et un CLOUD_SECRET prêts à coller dans .env.

  deploy <utilisateur@ip> [options]
      Archive le projet (sans node_modules, data, .git ni .env), l'envoie par
      scp puis lance deploy/install-oracle.sh via SSH (sudo requis).
      Options :
        --key <fichier>        clé privée SSH (ex. ~/.ssh/oracle.key)
        --ssh-port <port>      port SSH (22 par défaut)
        --domain <domaine>     active Caddy + HTTPS automatique (ex. live.example.com)
        --email <adresse>      e-mail Let's Encrypt (optionnel, avec --domain)
        --remote-dir <chemin>  dossier temporaire distant (${REMOTE_DIR_DEFAULT})
        --dry-run              affiche les étapes sans se connecter

  status <utilisateur@ip> [--key <fichier>] [--ssh-port <port>]
      Affiche l'état systemd et /api/cloud/health du serveur.

Exemples :
  npm run vps:doctor
  npm run vps:secrets
  npm run vps:deploy -- ubuntu@130.61.12.34 --key ~/.ssh/oracle.key --domain live.example.com
  npm run vps:status -- ubuntu@130.61.12.34 --key ~/.ssh/oracle.key
`.trim());
}

function fail(message) {
  console.error('Erreur : ' + message);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { out.flags.help = true; continue; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) {
        out.flags[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const key = a.slice(2);
      if (VALUE_FLAGS.has(key)) {
        if (i + 1 >= argv.length) fail(`option --${key} : valeur manquante`);
        out.flags[key] = argv[++i];
      } else {
        out.flags[key] = true;
      }
      continue;
    }
    out._.push(a);
  }
  return out;
}

function shQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function expandHome(p) {
  const s = String(p || '');
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(os.homedir(), s.slice(2));
  return s;
}

function nodeVersionOk() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 13);
}

function toolExists(name) {
  const res = spawnSync(name, ['--version'], { stdio: 'ignore', windowsHide: true });
  return !res.error;
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (res.error) {
    if (res.error.code === 'ENOENT') console.error(`Commande introuvable : ${cmd}`);
    else console.error(`Échec ${cmd} : ${res.error.message}`);
    return 127;
  }
  return res.status == null ? 1 : res.status;
}

function validateTarget(target) {
  if (!target) fail('destinataire manquant (ex. ubuntu@130.61.12.34)');
  if (!/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$/.test(target)) {
    fail(`destinataire invalide : ${target} (format attendu : utilisateur@ip-ou-domaine)`);
  }
}

function validateFlags(flags) {
  if (flags.domain && !/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(String(flags.domain))) {
    fail('domaine invalide (ex. live.example.com, sans https:// ni slash)');
  }
  if (flags.email && !/^[^\s@]+@[^\s@]+$/.test(String(flags.email))) {
    fail('adresse e-mail invalide');
  }
  if (flags.email && !flags.domain) {
    fail('--email nécessite aussi --domain');
  }
  if (flags['ssh-port'] !== undefined) {
    const p = Number(flags['ssh-port']);
    if (!Number.isInteger(p) || p < 1 || p > 65535) fail('port SSH invalide');
  }
  if (flags.key) {
    const keyPath = expandHome(flags.key);
    if (!fs.existsSync(keyPath)) fail(`clé SSH introuvable : ${keyPath}`);
  }
  const remoteDir = String(flags['remote-dir'] || REMOTE_DIR_DEFAULT);
  if (!/^\/[A-Za-z0-9._/-]+$/.test(remoteDir) || remoteDir.split('/').includes('..') || remoteDir === '/') {
    fail('--remote-dir doit être un chemin absolu simple (sans « .. »)');
  }
}

function sshArgs(flags) {
  const args = [];
  if (flags.key) args.push('-i', expandHome(flags.key));
  if (flags['ssh-port']) args.push('-p', String(flags['ssh-port']));
  args.push('-o', 'StrictHostKeyChecking=accept-new', '-o', 'ServerAliveInterval=30');
  return args;
}

function scpArgs(flags) {
  const args = [];
  if (flags.key) args.push('-i', expandHome(flags.key));
  if (flags['ssh-port']) args.push('-P', String(flags['ssh-port']));
  args.push('-o', 'StrictHostKeyChecking=accept-new');
  return args;
}

function cmdSecrets() {
  const token = crypto.randomBytes(24).toString('hex');
  const secret = crypto.randomBytes(32).toString('hex');
  console.log('# À coller dans .env (ou dans /etc/tiktok-live-cloud/tiktok-live-cloud.env)');
  console.log(`CLOUD_ADMIN_TOKEN=${token}`);
  console.log(`CLOUD_SECRET=${secret}`);
  console.log('\n# Conserve ces valeurs en lieu sûr : ne les commit pas et ne les partage pas.');
}

async function cmdDoctor(flags) {
  let failed = 0;
  const ok = (label, detail = '') => console.log(`  ✓ ${label}${detail ? ' — ' + detail : ''}`);
  const warn = (label, detail = '') => console.log(`  ! ${label}${detail ? ' — ' + detail : ''}`);
  const bad = (label, detail = '') => { failed++; console.log(`  ✗ ${label}${detail ? ' — ' + detail : ''}`); };

  console.log('Node.js et projet');
  if (nodeVersionOk()) ok(`Node.js ${process.version}`, '>= 22.13 requis pour node:sqlite');
  else bad(`Node.js ${process.version}`, 'Node.js >= 22.13 requis (24 LTS recommandé)');
  if (process.platform === 'linux' && fs.existsSync('/usr/bin/ffmpeg')) ok('FFmpeg système détecté');
  else warn('FFmpeg système non détecté sur cette machine', 'normal sur PC : il est installé sur le VPS / dans Docker');

  const requiredFiles = [
    'server.js', 'package.json', 'package-lock.json', '.env.example',
    'lib/cloud/index.js', 'lib/cloud/engine.js', 'views/cloud.html', 'public/js/cloud.js',
    'deploy/install-oracle.sh', 'deploy/tiktok-live-cloud.service', 'deploy/Caddyfile',
    'Dockerfile', 'docker-compose.yml', 'scripts/oracle.js',
  ];
  for (const rel of requiredFiles) {
    if (fs.existsSync(path.join(ROOT, rel))) ok(rel);
    else bad(rel, 'fichier manquant');
  }

  let gitignore = '';
  try { gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'); } catch { /* ignore */ }
  if (/^\.env\*?\s*$/m.test(gitignore) && /^!\.env\.example\s*$/m.test(gitignore)) ok('.gitignore protège .env et versionne .env.example');
  else bad('.gitignore', 'doit ignorer .env* et autoriser !.env.example');

  console.log('Outils de déploiement distant');
  for (const tool of ['ssh', 'scp', 'tar']) {
    if (toolExists(tool)) ok(tool);
    else bad(tool, 'requis pour npm run vps:deploy');
  }
  if (toolExists('docker')) ok('docker', 'optionnel (déploiement conteneurisé)');
  else warn('docker absent', 'optionnel : le déploiement systemd n’en a pas besoin');

  if (flags.url) {
    const base = String(flags.url).replace(/\/+$/, '');
    const url = /\/api\/cloud\/health$/.test(base) ? base : base + '/api/cloud/health';
    console.log(`Santé du serveur (${url})`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      const body = await res.text();
      if (res.ok) ok(`HTTP ${res.status}`, body.slice(0, 200));
      else bad(`HTTP ${res.status}`, body.slice(0, 200));
    } catch (err) {
      bad('injoignable', (err && err.message) || String(err));
    }
  } else {
    console.log('Astuce : ajoute --url https://ton-domaine pour tester un serveur déployé.');
  }

  if (failed) {
    console.error(`\n${failed} vérification(s) en échec.`);
    process.exit(1);
  }
  console.log('\nPrêt pour le déploiement VPS Oracle.');
}

function createArchive() {
  for (const item of ARCHIVE_ITEMS) {
    if (!fs.existsSync(path.join(ROOT, item))) fail(`fichier manquant pour l'archive : ${item}`);
  }
  const archive = path.join(os.tmpdir(), `tiktok-live-cloud-${Date.now()}.tar.gz`);
  const res = spawnSync('tar', ['-czf', archive, '-C', ROOT, ...ARCHIVE_ITEMS], { stdio: 'inherit' });
  if (res.error) fail('tar est introuvable ou inutilisable : ' + res.error.message);
  if (res.status !== 0) fail('échec de création de l’archive tar');
  return archive;
}

function cmdDeploy(args, flags) {
  const target = args[0];
  validateTarget(target);
  validateFlags(flags);

  const remoteDir = String(flags['remote-dir'] || REMOTE_DIR_DEFAULT).replace(/\/+$/, '');
  const remoteApp = `${remoteDir}/app`;
  const remoteArchive = `${remoteDir}/app.tar.gz`;
  const domain = flags.domain ? String(flags.domain) : '';
  const email = flags.email ? String(flags.email) : '';

  const envArgs = [];
  if (domain) envArgs.push(`DOMAIN=${domain}`);
  if (email) envArgs.push(`ACME_EMAIL=${email}`);

  const prepCmd = `rm -rf ${shQuote(remoteDir)} && mkdir -p ${shQuote(remoteDir)}`;
  const installTokens = ['sudo'];
  if (envArgs.length) installTokens.push('env', ...envArgs.map(shQuote));
  const installCmd = [
    `sudo rm -rf ${shQuote(remoteApp)}`,
    `&& sudo mkdir -p ${shQuote(remoteApp)}`,
    `&& sudo tar -xzf ${shQuote(remoteArchive)} -C ${shQuote(remoteApp)}`,
    `&& cd ${shQuote(remoteApp)}`,
    `&& ${installTokens.join(' ')} bash deploy/install-oracle.sh`,
  ].join(' ');

  const archive = createArchive();
  const sizeMo = (fs.statSync(archive).size / (1024 * 1024)).toFixed(1);
  console.log(`Archive prête (${sizeMo} Mo) : ${archive}`);

  try {
    if (flags['dry-run']) {
      console.log('\n[dry-run] Étapes qui seraient exécutées :');
      console.log(`  1. ssh ${target}`);
      console.log(`     $ ${prepCmd}`);
      console.log(`  2. scp ${archive} ${target}:${remoteArchive}`);
      console.log(`  3. ssh -t ${target}`);
      console.log(`     $ ${installCmd}`);
      return;
    }

    console.log(`\n1/3 Préparation du dossier distant sur ${target}…`);
    if (run('ssh', [...sshArgs(flags), target, prepCmd]) !== 0) fail('connexion SSH impossible (vérifie l’IP, l’utilisateur et --key)');

    console.log('2/3 Envoi de l’archive…');
    if (run('scp', [...scpArgs(flags), archive, `${target}:${remoteArchive}`]) !== 0) fail('échec de l’envoi scp');

    console.log('3/3 Installation sur le VPS (Node.js, FFmpeg, systemd, Caddy)…\n');
    const res = run('ssh', ['-t', ...sshArgs(flags), target, installCmd]);
    if (res !== 0) fail('l’installation distante a échoué (relis les messages ci-dessus)');

    const publicUrl = domain ? `https://${domain}` : 'http://<IP_PUBLIQUE>:3000';
    console.log(`\n✅ Déploiement terminé sur ${target}.`);
    console.log(`   Tableau de bord : ${publicUrl}/cloud`);
    console.log('   Récupère le jeton admin avec :');
    console.log(`     ssh ${flags.key ? `-i ${expandHome(flags.key)} ` : ''}${target} "sudo grep '^CLOUD_ADMIN_TOKEN=' ${ENV_FILE_REMOTE}"`);
    console.log(`   Puis ouvre ${publicUrl}/cloud?token=<JETON>`);
    if (!domain) {
      console.log('\n   Sans domaine HTTPS : ouvre le port 3000 dans Oracle Cloud ou utilise un tunnel SSH');
      console.log(`     ssh ${flags.key ? `-i ${expandHome(flags.key)} ` : ''}-L 3000:127.0.0.1:3000 ${target}`);
    }
    console.log(`\n   Suivi : npm run vps:status -- ${target}${flags.key ? ` --key ${flags.key}` : ''}${flags['ssh-port'] ? ` --ssh-port ${flags['ssh-port']}` : ''}`);
  } finally {
    try { fs.rmSync(archive, { force: true }); } catch { /* ignore */ }
  }
}

function cmdStatus(args, flags) {
  const target = args[0];
  validateTarget(target);
  validateFlags(flags);
  const remoteCmd = [
    'systemctl is-active tiktok-live-cloud 2>/dev/null || true',
    "echo '--- systemd ---'",
    'systemctl show tiktok-live-cloud -p ActiveState -p SubState -p MainPID -p NRestarts -p ExecMainStartTimestamp 2>/dev/null || true',
    "echo '--- santé ---'",
    'curl -fsS --max-time 5 http://127.0.0.1:3000/api/cloud/health || echo "health indisponible"',
  ].join('; ');
  const code = run('ssh', [...sshArgs(flags), target, remoteCmd]);
  if (code !== 0) fail('impossible d’interroger le serveur (SSH ou service)');
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  const cmd = parsed._.shift();
  if (!cmd || parsed.flags.help) {
    help();
    return;
  }
  switch (cmd) {
    case 'doctor':
      await cmdDoctor(parsed.flags);
      break;
    case 'secrets':
      cmdSecrets();
      break;
    case 'deploy':
      cmdDeploy(parsed._, parsed.flags);
      break;
    case 'status':
      cmdStatus(parsed._, parsed.flags);
      break;
    default:
      fail(`commande inconnue : ${cmd} (voir --help)`);
  }
}

main().catch(err => {
  console.error('Erreur inattendue :', (err && err.message) || err);
  process.exit(1);
});
