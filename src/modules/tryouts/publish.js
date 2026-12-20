// Team Recruitment: publishing the final teams, in stages, so nothing is revealed until every team is ready.
//
//   1. Preflight   my permissions, my role position, the announcement channel, every team (⛔ problems) and every
//                  player (still in the server?). Nothing is created or sent.
//   2. Prepare     a role, a text channel and a voice channel per team, HIDDEN: only the bot and the managers can see
//                  them, nobody gets the role yet. Safe to repeat: what exists is reused, never duplicated.
//   3. Validate    every team's role and channels really exist, and the rosters are still the ones that were checked.
//   4. Reveal      (the point of no return, saved before anything visible happens) the joint announcement, then per
//                  team: open the channels to the team role, give players the role, one welcome message. Then the
//                  private messages to everyone else.
//
// While a publication runs, rosters are locked (no adding, moving or removing players) so an outdated roster can't be
// published. Every step is written down as it happens (c.publication), so after a failure or a restart publishing
// continues where it stopped: roles, channels, the announcement, welcome messages and private messages are never
// made or sent twice. Role assignments that fail are kept per player with the reason, for the admins' overview.
//
// Data: c.publication = { id, status, by, startedAt, beat, roster, step, errors[], revealAt, announce { channelId,
//   messageIds[], sending }, dms { uid: result }, notifiedInterrupt, finishedAt }
//   status: preflight · preparing · ready · revealing · done · failed
// Per team: t.roleId, t.categoryId (its own category), t.textId, t.voiceId, t.linked { category, text, voice, role } (reused, never deleted), t.opened, t.welcomeId, t.assign { uid: { status, at, why } }

const { ChannelType, PermissionFlagsBits: P, OverwriteType } = require('discord.js');
const store = require('../../store');
const { report } = require('../../util/safe');
const { GAMES, roleLabel } = require('./games');
const S = require('./state');
const U = require('./ui');

const Teams = () => require('./teams');
const Apply = () => require('./apply');
const Manage = () => require('./manage');
const Sessions = () => require('./sessions');

const running = new Map(); // campaign id → { by, since } for publications running in this process right now
const ACTIVE = ['preflight', 'preparing', 'ready', 'revealing'];
const STALE_MS = 3 * 60_000; // a publication that hasn't moved for this long, and isn't running here, was interrupted

/** Rosters can't change while a publication is underway, or after the teams are announced. */
const rosterLocked = (c) => Boolean(c?.announcement?.publishedAt || (c?.publication && ACTIVE.includes(c.publication.status)));
const isRunning = (c) => running.has(c.id);
/** A publication that stopped half-way (bot restarted, or crashed) and isn't running now. */
const interrupted = (c) => Boolean(c.publication && ACTIVE.includes(c.publication.status) && !running.has(c.id));

/** A fingerprint of every roster (players, roles, captains, subs, names, types) to catch outdated rosters. */
function rosterKey(c) {
  return JSON.stringify(Object.values(c.teams).sort((a, b) => a.id.localeCompare(b.id)).map((t) => [t.id, t.name, t.track,
    t.members.map((m) => [m.uid, m.role, !!m.captain, !!m.sub]).sort((a, b) => a[0].localeCompare(b[0]))]));
}

// ── Why a Discord call failed, in plain words ───────────────
const TEMP_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'AbortError']);
/** left · permission · hierarchy · temporary · error */
function classify(err, { role, me } = {}) {
  const code = err?.code;
  const status = err?.status ?? err?.httpStatus;
  if (code === 10007 || code === 10013) return 'left';
  if (code === 50013 || code === 50001) {
    const mine = me?.roles?.highest?.position;
    if (role && typeof mine === 'number' && typeof role.position === 'number' && role.position >= mine) return 'hierarchy';
    return 'permission';
  }
  if (status === 429 || (status >= 500 && status < 600) || TEMP_CODES.has(code) || TEMP_CODES.has(err?.name) || /timeout|ECONNRESET|socket hang up|network/i.test(String(err?.message))) return 'temporary';
  return 'error';
}
const WHY = {
  ok: '✅ has the role',
  pending: '⏳ not given yet',
  left: '🚪 left the server',
  permission: '🔒 I\'m missing the Manage Roles permission',
  hierarchy: '🪜 my bot role is below the team role (move my role higher in Server Settings → Roles)',
  temporary: '🌩️ Discord had a temporary problem (retry)',
  error: '⚠️ unexpected error (retry)',
};
const unresolvedOf = (c) => {
  const out = [];
  for (const t of Object.values(c.teams)) for (const m of t.members) {
    if (!S.reachable(c, m.uid)) continue; // fakes, and real people in a silent test round, never get roles
    const st = t.assign?.[m.uid]?.status ?? (t.opened ? 'pending' : null);
    if (st && st !== 'ok' && !t.assign?.[m.uid]?.dismissed) out.push({ t, uid: m.uid, status: st, why: t.assign?.[m.uid]?.why });
  }
  return out;
};

// ── Small helpers ────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms).unref?.(); });
/** Run a Discord call, retrying temporary failures twice (short pauses). Throws the last error. */
async function withRetry(fn, tries = 3) {
  let last;
  for (let k = 0; k < tries; k++) {
    try { return await fn(); } catch (err) {
      last = err;
      if (classify(err) !== 'temporary' || k === tries - 1) throw err;
      await sleep(process.env.BOT_DATA_DIR ? 1 : 1500 * (k + 1));
    }
  }
  throw last;
}
function note(c, text) {
  const p = c.publication;
  if (!p) return;
  p.step = text;
  p.beat = Date.now();
  (p.log ??= []).push({ at: Date.now(), text: U.fit(text, 200) });
  if (p.log.length > 60) p.log.splice(0, p.log.length - 60);
}
/**
 * Critical checkpoints are written to disk straight away (not bundled), so a crash right after can't forget them.
 * A checkpoint that can't be written THROWS (store.persist): publishing then stops before the next Discord step
 * instead of carrying on with progress that only exists in memory (which could post an announcement twice after a
 * restart, or reveal teams whose preparation was never recorded).
 */
const checkpoint = (what = 'the publishing progress') => store.persist(what);
const isPersist = (err) => err?.code === 'PERSIST_FAILED';
const nonce = (...parts) => {
  let h = 0;
  for (const ch of parts.join('|')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return `to${h.toString(36)}${parts.join('').length.toString(36)}`.slice(0, 25);
};
async function botMember(guild) {
  return guild.members?.me ?? await guild.members?.fetchMe?.().catch(() => null) ?? null;
}
const can = (me, bit) => { try { return me?.permissions?.has ? Boolean(me.permissions.has(bit)) : true; } catch { return true; } };
const canIn = (ch, me, bits) => {
  try {
    const perms = ch?.permissionsFor?.(me);
    return perms ? bits.every((b) => perms.has(b)) : true;
  } catch { return true; }
};
async function fetchRole(guild, id) {
  if (!id) return null;
  return guild.roles.cache?.get?.(id) ?? await guild.roles.fetch?.(id).catch(() => null) ?? null;
}
const announceChannelId = (gid, c, i) => (c.test ? (S.managersChannel(gid, c) ?? store.guild(gid).panels?.tryouts?.channelId ?? i?.channelId) : S.settings(gid).announceChannelId);

// ── 1. Preflight ─────────────────────────────────────────────
/** Everything that would stop publishing, checked before anything is made. Returns { errors[], warnings[], guild, me, ch } */
async function preflight(client, gid, c, i) {
  const errors = [];
  const warnings = [];
  for (const x of Teams().allIssues(c)) if (x.level === 'block') errors.push(x.text);
  const guild = await client.guilds.fetch(gid).catch(() => null);
  if (!guild) return { errors: [...errors, 'I can\'t see the server right now (Discord problem?). Try again in a minute.'], warnings };
  const me = await botMember(guild);
  if (me) {
    if (!can(me, P.ManageRoles)) errors.push('I need the **Manage Roles** permission.');
    if (!can(me, P.ManageChannels)) errors.push('I need the **Manage Channels** permission.');
  }
  for (const t of Object.values(c.teams)) {
    const role = await fetchRole(guild, t.roleId);
    if (role && me?.roles?.highest && typeof role.position === 'number' && role.position >= me.roles.highest.position) errors.push(`${t.name}: its role is above my bot role. Move my role higher in Server Settings → Roles.`);
  }
  // linked categories, channels and roles must still exist and be the right kind; new ones must fit in the server
  let toMake = 0;
  for (const t of Object.values(c.teams)) {
    for (const k of LINK_KINDS) {
      const id = t[LINK_FIELD[k]];
      const thing = k === 'role' ? await fetchRole(guild, id) : await Sessions().fetchCh(client, id);
      if (thing && k !== 'role' && thing.type !== LINK_TYPE[k]) errors.push(`${t.name}: the linked ${LINK_LABEL[k]} isn't a ${LINK_LABEL[k]} any more. Link another one (Team Formation → ${t.name} → Link Existing).`);
      else if (!thing && t.linked?.[k]) errors.push(`${t.name}: the linked ${LINK_LABEL[k]} was deleted. Link another one or unlink it (Team Formation → ${t.name} → Link Existing).`);
      else if (!thing && k !== 'role') toMake++;
    }
  }
  // the shared category for team voice channels (🧰 Setup): must exist, and Discord allows 50 channels in a category
  const vc = await voiceCategory(client, gid, c);
  if (S.settings(gid).teamVoiceCategoryId && !vc) errors.push('The category for team voice channels (🧰 Setup) was deleted. Choose it again, or remove it to keep voice channels in each team\'s own category.');
  else if (vc) {
    const newVoice = Object.values(c.teams).filter((t) => !t.linked?.voice && !voiceIsLegacy(c, t)).length;
    const inside = guild.channels?.cache?.filter?.((x) => x.parentId === vc.id)?.size;
    const already = Object.values(c.teams).filter((t) => t.voiceId && guild.channels?.cache?.get?.(t.voiceId)?.parentId === vc.id).length;
    if (typeof inside === 'number' && inside - already + newVoice > 50) errors.push(`The category for team voice channels has ${inside} channels and needs room for ${newVoice - already} more: Discord allows 50 per category. Delete old voice channels there or choose another category in 🧰 Setup.`);
    if (me && !canIn(vc, me, [P.ViewChannel, P.ManageChannels])) errors.push(`I need View Channel and Manage Channels in the category for team voice channels (<#${vc.id}>).`);
  }
  const have = guild.channels?.cache?.size;
  if (typeof have === 'number' && have + toMake > 500) errors.push(`The server has ${have} channels and publishing needs ${toMake} more: Discord allows 500. Delete old channels, or link existing team categories.`);
  const ch = await Sessions().fetchCh(client, announceChannelId(gid, c, i));
  if (!ch?.send) errors.push(c.test ? 'I can\'t find the managers\' channel for the test announcement (🧰 Setup).' : 'I can\'t find the announcement channel. Set it in 🧰 Setup.');
  else if (me && !canIn(ch, me, [P.ViewChannel, P.SendMessages])) errors.push(`I can't post in <#${ch.id}> (I need View Channel and Send Messages there).`);
  // every real player still in the server?
  const real = [...new Set(Object.values(c.teams).flatMap((t) => t.members.map((m) => m.uid)).filter((u) => !S.isFake(u)))];
  let unsure = 0;
  for (const uid of real) {
    try {
      await withRetry(() => guild.members.fetch({ user: uid, force: false }).then((m) => { if (!m) { const e = new Error('Unknown Member'); e.code = 10007; throw e; } return m; }));
    } catch (err) {
      const why = classify(err);
      const name = c.apps[uid]?.name ?? uid;
      if (why === 'left') errors.push(`${name} has left the server: remove them from ${S.teamOf(c, uid)?.name ?? 'their team'} (or ask them to rejoin).`);
      else unsure++;
    }
  }
  if (unsure) errors.push(`I couldn't check ${unsure} player${unsure > 1 ? 's' : ''} (Discord didn't answer). Try again in a minute.`);
  return { errors, warnings, guild, me, ch };
}

// ── 2. Prepare (hidden) ──────────────────────────────────────
function overwrites(client, gid, c, guild, role, { open }) {
  const st = S.settings(gid);
  const managers = [st.adminRoleId, st.managerRoleId, st.gameRoles?.[c.game], store.guild(gid).board?.roleId].filter(Boolean);
  const teamPerms = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.Connect, P.Speak, P.UseVAD, P.AttachFiles, P.EmbedLinks];
  return [
    { id: guild.roles.everyone.id, type: OverwriteType.Role, deny: [P.ViewChannel] },
    { id: client.user.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.SendMessages, P.Connect, P.ManageChannels, P.MoveMembers, P.ReadMessageHistory] },
    open ? { id: role.id, type: OverwriteType.Role, allow: teamPerms } : { id: role.id, type: OverwriteType.Role, deny: [P.ViewChannel] },
    ...[...new Set(managers)].map((id) => ({ id, type: OverwriteType.Role, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.Connect, P.Speak, P.MoveMembers] })),
  ];
}
// Team voice channels can instead go in ONE shared category (🧰 Setup → Category for team voice channels), so everyone
// sees who is on voice: after the announcement the channel is visible to the whole server, but only the team (and
// staff) can join. Before the announcement it is hidden like everything else. Test rounds never make it visible.
async function voiceCategory(client, gid, c) {
  const id = S.settings(gid).teamVoiceCategoryId;
  if (!id) return null;
  const cat = await Sessions().fetchCh(client, id);
  return cat?.type === ChannelType.GuildCategory ? cat : null;
}
/** A team announced before 1.9.1 keeps its voice channel where it is. */
const voiceIsLegacy = (c, t) => Boolean((t.opened || c.announcement?.publishedAt) && !t.categoryId && !t.linked?.category);
/** Is this team's voice channel the "everyone can see, only the team can join" kind? */
const sharedVoice = (gid, c, t, voice) => Boolean(voice && !t.linked?.voice && S.settings(gid).teamVoiceCategoryId && voice.parentId === S.settings(gid).teamVoiceCategoryId);
/** After the announcement: let the whole server see the team's voice channel, but not join it. */
async function showVoice(client, gid, c, t, guild, voice) {
  if (c.test || !sharedVoice(gid, c, t, voice)) return;
  await withRetry(() => voice.permissionOverwrites.edit(guild.roles.everyone.id, { ViewChannel: true, Connect: false }, { reason: `Team Recruitment: ${t.name} voice is visible to everyone, team-only to join` }));
}
/**
 * Keep an existing team voice channel where 🧰 Setup says it belongs (Check & Fix Team Channels): in the shared voice
 * category (visible to everyone once announced, team-only to join), or back in the team's own category, private again.
 * Linked voice channels and teams announced before 1.9.1 are left alone.
 */
async function placeVoice(client, gid, c, t, guild) {
  if (t.linked?.voice || voiceIsLegacy(c, t)) return;
  const voice = await Sessions().fetchCh(client, t.voiceId);
  if (!voice?.setParent) return;
  const vcat = await voiceCategory(client, gid, c);
  const reason = `Team Recruitment: ${t.name} voice channel`;
  if (vcat) {
    if (voice.parentId !== vcat.id) await withRetry(() => voice.setParent(vcat.id, { lockPermissions: false, reason }));
    if (t.opened) await showVoice(client, gid, c, t, guild, voice);
  } else if (t.categoryId && voice.parentId !== t.categoryId) {
    await withRetry(() => voice.setParent(t.categoryId, { lockPermissions: false, reason }));
    await withRetry(() => voice.permissionOverwrites.edit(guild.roles.everyone.id, { ViewChannel: false, Connect: null }, { reason }));
  }
}
// Each team gets its OWN private category (named after the team) with its text and voice channel inside, matching
// how the server is organised. Anything a manager linked (Team Formation → team → Link Existing) is reused as it is:
// never recreated, never hidden from the people who can already see it, never deleted by clean-up.
const LINK_KINDS = ['category', 'text', 'voice', 'role'];
const LINK_FIELD = { category: 'categoryId', text: 'textId', voice: 'voiceId', role: 'roleId' };
const LINK_TYPE = { category: ChannelType.GuildCategory, text: ChannelType.GuildText, voice: ChannelType.GuildVoice };
const LINK_LABEL = { category: 'category', text: 'text channel', voice: 'voice channel', role: 'role' };
const gone = (t, k) => Object.assign(new Error(`the linked ${LINK_LABEL[k]} for ${t.name} was deleted: link another one or unlink it`), { code: 'GONE' });
/** Make sure the bot and the staff can see a linked channel/category, without touching anyone else's access. */
async function ensureStaff(client, gid, c, ch) {
  const st = S.settings(gid);
  const staff = [...new Set([st.adminRoleId, st.managerRoleId, st.gameRoles?.[c.game], store.guild(gid).board?.roleId].filter(Boolean))];
  await withRetry(() => ch.permissionOverwrites.edit(client.user.id, { ViewChannel: true, SendMessages: true, Connect: true, ManageChannels: true, ManageRoles: true, MoveMembers: true, ReadMessageHistory: true }, { reason: 'Team Recruitment: linked team channel' }));
  for (const id of staff) await withRetry(() => ch.permissionOverwrites.edit(id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, Connect: true, Speak: true }, { reason: 'Team Recruitment: staff access' }));
}
async function prepareTeam(client, gid, c, t, guild) {
  const name = Teams().channelName(gid, c, t);
  const roleName = `${c.test ? '[TEST] ' : ''}${GAMES[c.game].short} ${t.name}`.slice(0, 90);
  const track = (kind, id) => { if (c.test && id) (c.testArtifacts ??= []).push({ kind, id }); };
  const reason = `Team Recruitment: ${c.name}`;
  t.linked ??= {};
  // role: a linked one, the one made before, or a new one (never someone else's role with the same name: that could be a real team)
  let role = await fetchRole(guild, t.roleId);
  if (!role && t.linked.role) throw gone(t, 'role');
  if (!role) {
    role = await withRetry(() => guild.roles.create({ name: roleName, mentionable: false, reason }));
    track('role', role.id);
    t.roleId = role.id; t.opened = false; checkpoint();
  }
  const ow = overwrites(client, gid, c, guild, role, { open: Boolean(t.opened) });
  // the team's own category. A team announced before 1.9.1 (channels in the old shared category) is left exactly where
  // it is: a deleted channel is made again next to its sibling, nothing is moved.
  const legacy = Boolean((t.opened || c.announcement?.publishedAt) && !t.categoryId && !t.linked.category);
  let cat = legacy ? null : await Sessions().fetchCh(client, t.categoryId);
  if (cat && cat.type !== ChannelType.GuildCategory) cat = null;
  if (!cat && t.linked.category) throw gone(t, 'category');
  if (legacy) {
    const sib = (await Sessions().fetchCh(client, t.textId)) ?? (await Sessions().fetchCh(client, t.voiceId));
    cat = sib?.parentId ? { id: sib.parentId, legacy: true } : null;
  } else if (!cat) {
    cat = await withRetry(() => guild.channels.create({ name: `${c.test ? '[TEST] ' : ''}${t.name}`.slice(0, 90), type: ChannelType.GuildCategory, permissionOverwrites: ow, reason }));
    track('channel', cat.id);
    t.categoryId = cat.id; checkpoint();
  } else if (t.linked.category) await ensureStaff(client, gid, c, cat);
  const vcat = legacy ? null : await voiceCategory(client, gid, c);
  const parentOf = (k) => (k === 'voice' && vcat ? vcat.id : cat?.id);
  for (const [k, field, type, make] of [
    ['text', 'textId', ChannelType.GuildText, () => ({ name, type: ChannelType.GuildText })],
    ['voice', 'voiceId', ChannelType.GuildVoice, () => ({ name: `🔊 ${c.test ? 'Test ' : ''}${GAMES[c.game].short} ${t.name}`.slice(0, 90), type: ChannelType.GuildVoice })],
  ]) {
    let ch = await Sessions().fetchCh(client, t[field]);
    if (ch && ch.type !== type) ch = null;
    if (!ch && t.linked[k]) throw gone(t, k);
    if (!ch) {
      ch = await withRetry(() => guild.channels.create({ ...make(), parent: parentOf(k), permissionOverwrites: ow, reason }));
      track('channel', ch.id);
      t[field] = ch.id; if (k === 'text') t.welcomeId = null; checkpoint();
    } else if (t.linked[k]) await ensureStaff(client, gid, c, ch);
    else if (cat && !cat.legacy && parentOf(k) && ch.parentId !== parentOf(k) && ch.setParent) {
      // made by an older version, or the voice category setting changed: move it to where it belongs now, access unchanged
      await withRetry(() => ch.setParent(parentOf(k), { lockPermissions: false, reason }));
      if (k === 'voice' && t.opened) await showVoice(client, gid, c, t, guild, await Sessions().fetchCh(client, ch.id));
    }
  }
  t.provisioned = true;
  t.error = null;
  return { role, category: cat?.legacy ? null : cat, text: await Sessions().fetchCh(client, t.textId), voice: await Sessions().fetchCh(client, t.voiceId) };
}

// ── 4. Reveal ────────────────────────────────────────────────
/** Look for a message the bot already posted (after a crash between posting and saving), so it isn't posted twice. */
async function findMine(client, ch, since, test) {
  try {
    const msgs = await ch.messages?.fetch?.({ limit: 30 });
    for (const m of msgs?.values?.() ?? []) {
      if (m.author?.id !== client.user.id || (m.createdTimestamp ?? 0) < since) continue;
      if (test(JSON.stringify(m.components ?? []) + JSON.stringify(m.embeds ?? []))) return m;
    }
  } catch { /* can't read history: fall back to posting */ }
  return null;
}
async function postAnnouncement(client, gid, c, ch) {
  const p = c.publication;
  p.announce ??= { channelId: ch.id, messageIds: [] };
  const parts = Teams().announcementMessages(gid, c);
  for (let k = 0; k < parts.length; k++) {
    if (p.announce.messageIds[k]) continue;
    if (p.announce.sending === k) { // we were posting this part when the bot stopped: did it go out?
      const found = await findMine(client, ch, p.revealAt ?? 0, (s) => s.includes(k === 0 ? `Meet the ${GAMES[c.game].name} Teams` : c.name));
      if (found && !p.announce.messageIds.includes(found.id)) { p.announce.messageIds[k] = found.id; checkpoint(); continue; }
    }
    p.announce.sending = k; checkpoint();
    const msg = await withRetry(() => ch.send({ ...parts[k], nonce: nonce(c.id, p.id, 'a', k), enforceNonce: true }));
    p.announce.messageIds[k] = msg.id;
    p.announce.sending = null;
    checkpoint();
  }
  c.announcement = { ...(c.announcement ?? {}), publishedAt: c.announcement?.publishedAt ?? Date.now(), channelId: ch.id, messageId: p.announce.messageIds[0], messageIds: [...p.announce.messageIds] };
  c.status = 'completed';
  checkpoint();
}
/** Open a team's channels to its role, give players the role, post the welcome. Records every player's result. */
async function revealTeam(client, gid, c, t, guild, me, { only = null } = {}) {
  const role = await fetchRole(guild, t.roleId);
  if (!role) throw Object.assign(new Error(`the role for ${t.name} was deleted`), { code: 'GONE' });
  const text = await Sessions().fetchCh(client, t.textId);
  const voice = await Sessions().fetchCh(client, t.voiceId);
  if (!text || !voice) throw Object.assign(new Error(`a channel for ${t.name} was deleted`), { code: 'GONE' });
  if (!t.opened) {
    const teamPerms = { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, Connect: true, Speak: true, UseVAD: true, AttachFiles: true, EmbedLinks: true };
    const cat = await Sessions().fetchCh(client, t.categoryId);
    for (const ch of [cat, text, voice].filter(Boolean)) await withRetry(() => ch.permissionOverwrites.edit(role.id, teamPerms, { reason: `Team Recruitment: ${c.name} announced` }));
    await showVoice(client, gid, c, t, guild, voice);
    t.opened = true;
    checkpoint();
  }
  t.assign ??= {};
  for (const m of t.members) {
    if (!S.reachable(c, m.uid)) continue; // test rounds only give roles to real people after an explicit opt-in
    if (only && !only.includes(m.uid)) continue;
    if (t.assign[m.uid]?.status === 'ok') continue;
    try {
      await withRetry(() => guild.members.addRole({ user: m.uid, role: role.id, reason: `Team Recruitment: ${t.name}` }));
      t.assign[m.uid] = { status: 'ok', at: Date.now() };
    } catch (err) {
      const why = classify(err, { role, me });
      t.assign[m.uid] = { status: why, at: Date.now(), why: U.fit(String(err?.message ?? err), 120), tries: (t.assign[m.uid]?.tries ?? 0) + 1 };
      if (why === 'error') report('tryouts role', err);
    }
    store.save();
  }
  if (!t.welcomeId && !t.welcomed) {
    const found = await findMine(client, text, c.publication?.revealAt ?? 0, (s) => s.includes(`Welcome to ${t.name}`));
    if (found) t.welcomeId = found.id;
    else {
      const g = GAMES[c.game];
      const roster = t.members.map((m) => `${roleLabel(c.game, m.role)} · ${S.isFake(m.uid) ? `**${c.apps[m.uid]?.name}**` : `<@${m.uid}>`}${m.captain ? ' ⭐ Captain' : ''}${m.sub ? ' (substitute)' : ''}`);
      const ping = t.members.filter((m) => S.reachable(c, m.uid)).map((m) => m.uid);
      const msg = await withRetry(() => text.send({ content: c.test ? undefined : `<@&${role.id}>`, allowedMentions: c.test ? { parse: [], users: ping } : { roles: [role.id], users: ping }, nonce: nonce(c.id, t.id, 'w'), enforceNonce: true,
        embeds: [U.card({ title: `👋 Welcome to ${t.name}!${c.test ? ' (TEST)' : ''}`, lines: [`Your new ${S.TRACKS[t.track].short} Team for **${g.name}**.`, '', ...roster, '', (sharedVoice(gid, c, t, voice) ? `This channel is only for your team and the Tryout Managers. Your voice channel is <#${voice.id}>: everyone can see who's in it, but only your team can join.` : `This channel and <#${voice.id}> are only for your team and the Tryout Managers.`) + `${t.members.some((m) => m.captain) ? ' Your captain organises practice times: agree on a first one this week!' : ' Agree on a first practice time this week!'}`], note: c.name })] }));
      t.welcomeId = msg?.id ?? 'sent';
    }
    t.welcomed = true;
    checkpoint();
  }
  const open = t.members.filter((m) => S.reachable(c, m.uid) && t.assign[m.uid]?.status !== 'ok' && !t.assign[m.uid]?.dismissed);
  t.complete = open.length === 0;
}
/**
 * Every applicant's outcome, decided BEFORE anything is revealed (and saved with the "revealing" checkpoint), so
 * nobody can ever see a half-finished or contradictory result: My Application shows it from the moment the
 * announcement exists, whether or not the private message arrives.
 *   placed     on a team
 *   pending    the managers marked "decision pending" (or the older "Further Review Needed" recommendation)
 *   notplaced  everyone else
 */
function decideOutcomes(c) {
  for (const a of S.activeApps(c)) {
    a.outcome = S.teamOf(c, a.uid) ? 'placed' : (a.decision === 'pending' || a.rec === 'further') ? 'pending' : 'notplaced';
  }
}
const resultText = (c, a, t) => (t ? `🎉 You're on **${t.name}** (${S.TRACKS[t.track].short} Team)! Your team channel: <#${t.textId}>.`
  : a.outcome === 'pending' ? 'Thank you for applying! Your placement is still being decided: the Tryout Managers will get back to you personally. You\'ll see the final result here too.'
    : 'Thank you for applying and for your time at the tryouts. We couldn\'t offer you a spot on a team this round. We\'d love to see you at our inhouses and events, and in the next recruitment round!');
async function sendResults(client, gid, c, alive = () => true) {
  const p = c.publication;
  p.dms ??= {};
  for (const a of S.activeApps(c)) {
    if (!alive()) return false;
    const t = S.teamOf(c, a.uid);
    a.outcome ??= t ? 'placed' : 'notplaced'; // decided before the reveal; this only covers publications from before 1.9.0
    if (p.dms[a.uid] && p.dms[a.uid] !== 'pending') continue; // never twice ('sending' after a crash = maybe sent: not repeated)
    const text = resultText(c, a, t);
    S.addUpdate(a, text.replace(/\*\*/g, ''));
    p.dms[a.uid] = 'sending';
    store.save();
    p.dms[a.uid] = await Apply().dmUser(client, a.uid, { embeds: [U.card({ title: `${t ? '🎉' : '💜'} ${GAMES[c.game].name} Team Recruitment${c.test ? ' (TEST)' : ''}`, kind: t ? 'good' : 'info', lines: [text], note: c.name })] }, c);
    store.save();
  }
  return true;
}

/**
 * Rounds published before 1.8.0 have no publication record: treat them as done, with channels already open, and
 * turn the old "missing" list into unresolved role assignments (so admins can see and retry them).
 */
function adoptLegacy(c) {
  if (c.publication || !c.announcement?.publishedAt) return;
  c.publication = { id: 'legacy', status: 'done', by: 'bot', startedAt: c.announcement.publishedAt, finishedAt: c.announcement.publishedAt, errors: [], log: [], dms: {}, legacy: true,
    announce: { channelId: c.announcement.channelId, messageIds: c.announcement.messageIds ?? [c.announcement.messageId].filter(Boolean) } };
  for (const a of S.activeApps(c)) c.publication.dms[a.uid] = 'legacy';
  for (const t of Object.values(c.teams)) {
    if (t.provisioned) t.opened = true;
    t.assign ??= {};
    for (const m of t.members) if (!S.isFake(m.uid) && !t.assign[m.uid]) t.assign[m.uid] = (t.missing ?? []).includes(m.uid) ? { status: 'error', at: Date.now(), why: 'could not be given in an earlier version (reason unknown)' } : { status: 'ok', at: c.announcement.publishedAt };
  }
  store.save();
}

// ── The whole run ────────────────────────────────────────────
/**
 * Publish (or continue publishing) a round. Returns { ok, stage, errors[], warnings[], failed[], dms, channelId }.
 * Only one run per round at a time (a second click gets { busy }).
 */
async function run(client, gid, c, opts = {}) {
  if (running.has(c.id)) return { busy: running.get(c.id) };
  running.set(c.id, { by: opts.by ?? 'bot', since: Date.now() });
  try {
    return await runInner(client, gid, c, opts);
  } catch (err) {
    if (!isPersist(err)) throw err;
    // a checkpoint couldn't be saved: stop right here, before the next Discord step
    const p = c.publication;
    const revealing = p?.status === 'revealing';
    if (p) {
      if (!revealing) { p.status = 'failed'; p.stage = 'save'; p.failedAt = Date.now(); }
      p.errors = [`Saving the progress failed (${err.message}). ${revealing ? 'I stopped and will finish the announcement automatically once saving works again (or press Resume Publishing).' : 'Nothing was revealed. Fix the disk problem (SparkedHost → disk space), then publish again.'}`];
      note(c, 'Stopped: progress could not be saved');
      store.flush();
    }
    report('tryouts publish checkpoint', err);
    return { errors: p?.errors ?? [err.message], stage: revealing ? 'reveal' : 'save' };
  } finally { running.delete(c.id); }
}
async function runInner(client, gid, c, { by = 'bot', i = null, only = null, alive = () => true } = {}) {
  {
    adoptLegacy(c);
    if (c.publication?.status === 'done') return await repair(client, gid, c, { by, only });
    if (!c.publication || ['failed'].includes(c.publication.status) || !ACTIVE.includes(c.publication.status)) {
      c.publication = { id: `p${Date.now().toString(36)}`, status: 'preflight', by, startedAt: Date.now(), beat: Date.now(), errors: [], log: [], dms: {} };
    }
    const p = c.publication;
    p.by = by;
    p.notifiedInterrupt = false;
    if (p.status !== 'revealing') {
      // 1. preflight
      p.status = 'preflight'; note(c, 'Checking permissions, channels, teams and players');
      store.save();
      const pre = await preflight(client, gid, c, i);
      p.warnings = pre.warnings;
      if (pre.errors.length) return fail(c, pre.errors, 'preflight');
      // 2. prepare, hidden
      p.status = 'preparing'; p.roster = rosterKey(c); note(c, 'Preparing hidden roles and channels');
      checkpoint();
      const failed = [];
      for (const t of Object.values(c.teams)) {
        try { await prepareTeam(client, gid, c, t, pre.guild); note(c, `Prepared ${t.name}`); } catch (err) {
          if (isPersist(err)) throw err;
          const why = classify(err);
          t.provisioned = false;
          t.error = why === 'permission' || why === 'hierarchy' ? 'missing Manage Roles / Manage Channels permission (or my role is too low)' : why === 'temporary' ? 'Discord had a temporary problem' : U.fit(String(err?.message ?? err), 100);
          failed.push(t);
          if (why === 'error') report('tryouts prepare', err);
        }
        store.save();
      }
      if (failed.length) return { ...fail(c, failed.map((t) => `${t.name}: ${t.error}`), 'prepare'), failed };
      // 3. validate
      p.status = 'ready'; note(c, 'Checking that every team is ready');
      const problems = [];
      for (const t of Object.values(c.teams)) {
        if (!(await fetchRole(pre.guild, t.roleId))) problems.push(`${t.name}: its role is missing`);
        if (!(await Sessions().fetchCh(client, t.textId)) || !(await Sessions().fetchCh(client, t.voiceId))) problems.push(`${t.name}: a channel is missing`);
      }
      if (p.roster !== rosterKey(c)) problems.push('A roster changed while publishing. Check the teams and publish again.');
      if (Teams().allIssues(c).some((x) => x.level === 'block')) problems.push('There are new ⛔ problems in the teams.');
      if (problems.length) return fail(c, problems, 'validate');
      // 4. reveal: every outcome is decided and saved before the first visible step, so a restart continues instead of
      // starting over, and no applicant ever sees a result that isn't final
      decideOutcomes(c);
      p.status = 'revealing'; p.revealAt = Date.now(); note(c, 'Revealing: announcement');
      try { checkpoint('the decision to publish'); } catch (err) { p.status = 'ready'; throw err; }
    }
    const guild = await client.guilds.fetch(gid).catch(() => null);
    if (!guild) { note(c, 'Waiting for Discord'); store.save(); return { errors: ['I can\'t see the server right now. Press Resume Publishing in a minute.'], stage: 'reveal' }; }
    const me = await botMember(guild);
    const ch = await Sessions().fetchCh(client, p.announce?.channelId ?? announceChannelId(gid, c, i));
    if (!ch?.send) { note(c, 'The announcement channel is missing'); store.save(); return { errors: ['I can\'t find the announcement channel. Fix it in 🧰 Setup, then press Resume Publishing.'], stage: 'reveal' }; }
    try { await postAnnouncement(client, gid, c, ch); } catch (err) {
      if (isPersist(err)) throw err;
      note(c, 'The announcement could not be posted'); store.save();
      report('tryouts announcement', err);
      return { errors: [`Discord didn't accept the announcement (${WHY[classify(err)] ?? 'error'}). Nothing about the teams is visible yet except what's already posted. Press Resume Publishing.`], stage: 'reveal' };
    }
    const problems = [];
    for (const t of Object.values(c.teams)) {
      if (!alive()) { note(c, 'Paused (will continue)'); store.save(); return { errors: ['Publishing paused half-way; it continues automatically.'], stage: 'reveal' }; }
      note(c, `Revealing: ${t.name}`);
      try { await revealTeam(client, gid, c, t, guild, me); } catch (err) { if (isPersist(err)) throw err; problems.push(`${t.name}: ${err.code === 'GONE' ? err.message : WHY[classify(err)] ?? 'error'}`); if (err.code !== 'GONE') report('tryouts reveal', err); }
      store.save();
    }
    note(c, 'Sending private results');
    if (!(await sendResults(client, gid, c, alive))) { note(c, 'Paused while sending results (will continue)'); store.save(); return { errors: ['Publishing paused while sending the private results; it continues automatically.'], stage: 'reveal' }; }
    p.status = 'done'; p.finishedAt = Date.now(); p.errors = problems; note(c, problems.length ? 'Published, with problems to fix' : 'Published');
    S.history(c, by, 'published the teams');
    checkpoint();
    Apply().refreshPanel(client, gid);
    Manage().refreshStaffPanel(client, gid);
    const dms = Object.values(p.dms).filter((x) => x === 'sent').length;
    return { ok: true, dms, channelId: ch.id, problems, unresolved: unresolvedOf(c) };
  }
}
function fail(c, errors, stage) {
  const p = c.publication;
  p.status = 'failed'; p.errors = errors; p.failedAt = Date.now(); p.stage = stage;
  note(c, `Stopped at ${stage}: nothing was revealed`);
  store.flush(); // best effort: a stopped publication is safe to retry even if this isn't saved
  return { errors, stage };
}
/** After publishing: fix missing channels' access, retry role assignments (all, or some players), never re-announce. */
async function repair(client, gid, c, { by = 'bot', only = null } = {}) {
  adoptLegacy(c);
  const guild = await client.guilds.fetch(gid).catch(() => null);
  if (!guild) return { errors: ['I can\'t see the server right now. Try again in a minute.'] };
  const me = await botMember(guild);
  const problems = [];
  for (const t of Object.values(c.teams)) {
    if (only && !t.members.some((m) => only.includes(m.uid))) continue;
    try {
      if (!(await fetchRole(guild, t.roleId)) || !(await Sessions().fetchCh(client, t.textId)) || !(await Sessions().fetchCh(client, t.voiceId))) {
        t.opened = false; // something was deleted by hand: make it again (hidden first), then open it
        await prepareTeam(client, gid, c, t, guild);
        for (const m of t.members) if (t.assign?.[m.uid]?.status === 'ok') t.assign[m.uid].status = 'pending';
      } else await placeVoice(client, gid, c, t, guild);
      await revealTeam(client, gid, c, t, guild, me, { only });
    } catch (err) { if (isPersist(err)) throw err; problems.push(`${t.name}: ${err.code === 'GONE' ? err.message : WHY[classify(err)] ?? 'error'}`); }
  }
  if (c.publication) { c.publication.errors = problems; note(c, `Retried by ${by === 'bot' ? 'the bot' : 'an admin'}`); }
  checkpoint();
  return { ok: true, repaired: true, problems, unresolved: unresolvedOf(c) };
}
/** Before the reveal, an admin can stop a publication: rosters unlock, the hidden roles and channels are kept for next time. */
function cancel(c) {
  if (!c.publication || c.publication.status === 'revealing' || c.publication.status === 'done') return false;
  if (running.has(c.id)) return false;
  c.publication.status = 'failed';
  c.publication.errors = ['Stopped by an admin before anything was revealed.'];
  note(c, 'Stopped before the reveal');
  store.flush();
  return true;
}

/**
 * Every 30 seconds: a publication that stopped half-way (restart or crash) is reported once to the managers. If the
 * reveal had already started it is finished automatically (the announcement is out, so the players must get their
 * roles); before the reveal it is marked as stopped, so rosters unlock and an admin publishes again.
 */
async function tick(client, ctx) {
  const alive = () => !ctx || ctx.alive();
  for (const gid of store.guildIds()) {
    for (const c of Object.values(store.guild(gid).recruitment?.campaigns ?? {})) {
      if (!alive()) return;
      const p = c.publication;
      if (!p || !interrupted(c) || Date.now() - (p.beat ?? 0) < STALE_MS) continue;
      if (store.status().failingSince) continue; // saving is broken: resuming now could repeat steps after a restart
      if (p.status === 'revealing') {
        if (!p.notifiedInterrupt) {
          p.notifiedInterrupt = true; store.save();
          await Apply().logToManagers(client, gid, c, U.card({ title: '🔧 Finishing an Interrupted Team Announcement', kind: 'warn', lines: [`Publishing **${c.name}** stopped half-way (the bot restarted). I'm finishing it now: nothing is posted or sent twice.`] })).catch(() => {});
        }
        const res = await run(client, gid, c, { by: 'bot', alive }).catch((err) => { report('tryouts resume', err); return null; });
        if (res?.ok && (res.problems?.length || res.unresolved?.length)) {
          await Apply().logToManagers(client, gid, c, U.card({ title: '⚠️ Team Announcement Finished, With Problems', kind: 'warn', lines: [`**${c.name}** is published.`, ...(res.problems ?? []).slice(0, 5).map((x) => `• ${x}`), res.unresolved?.length ? `• ${res.unresolved.length} player(s) didn't get their team role: Team Formation → Announcement → Role Assignments.` : null].filter(Boolean) })).catch(() => {});
        }
      } else {
        fail(c, ['Publishing was interrupted (the bot restarted) before anything was revealed. Rosters are unlocked: press Publish Teams again.'], 'interrupted');
        await Apply().logToManagers(client, gid, c, U.card({ title: '⚠️ Team Publishing Interrupted', kind: 'warn', lines: [`Publishing **${c.name}** stopped before the reveal (the bot restarted). Nothing was announced. Press **Publish Teams** again when ready.`] })).catch(() => {});
      }
    }
  }
}

module.exports = { LINK_KINDS, LINK_FIELD, LINK_TYPE, LINK_LABEL, adoptLegacy, run, repair, decideOutcomes, resultText, cancel, tick, preflight, prepareTeam, revealTeam, classify, rosterKey, rosterLocked, interrupted, isRunning, unresolvedOf, WHY, ACTIVE, _running: running };
