const { test } = require('node:test');
const assert = require('node:assert/strict');
const { RoleManager } = require(process.env.JUBBIO_DIST ? `${process.env.JUBBIO_DIST}/managers/RoleManager` : '../dist/managers/RoleManager');

// Jubbio contract: a SMALLER positive position is MORE senior (1 > 2 > 3); @everyone (0) is lowest.
function guildWithRoles(roles, memberRoleIds = []) {
  const guild = { id: 'g', client: { rest: {} }, members: { cache: new Map([['m', { roles: memberRoleIds }]]) } };
  const manager = new RoleManager(guild);
  for (const r of roles) manager._add({ id: r.id, name: r.id, position: r.position });
  return manager;
}
const ROLES = [{ id: 'g', position: 0 }, { id: 'admin', position: 1 }, { id: 'mod', position: 3 }, { id: 'member', position: 7 }];

test('highest is the most senior normal role, not the largest position', () => {
  assert.equal(guildWithRoles(ROLES).highest.id, 'admin');
});

test('highest falls back to @everyone when there is no normal role', () => {
  assert.equal(guildWithRoles([{ id: 'g', position: 0 }]).highest.id, 'g');
});

test('comparePositionTo is positive when the receiver is more senior', () => {
  const roles = guildWithRoles(ROLES).cache;
  assert.ok(roles.get('admin').comparePositionTo(roles.get('mod')) > 0);
  assert.ok(roles.get('mod').comparePositionTo(roles.get('admin')) < 0);
  assert.equal(roles.get('mod').comparePositionTo(roles.get('mod')), 0);
});

test('@everyone ranks below every normal role', () => {
  const roles = guildWithRoles(ROLES).cache;
  assert.ok(roles.get('member').comparePositionTo(roles.get('g')) > 0);
  assert.ok(roles.get('g').comparePositionTo(roles.get('member')) < 0);
  assert.equal(roles.get('g').comparePositionTo(roles.get('g')), 0);
});

test('comparePositions accepts ids and matches comparePositionTo', () => {
  const manager = guildWithRoles(ROLES);
  assert.ok(manager.comparePositions('admin', 'member') > 0);
  assert.ok(manager.comparePositions('member', 'admin') < 0);
});

test('botRoleFor returns the member\'s most senior role', () => {
  assert.equal(guildWithRoles(ROLES, ['member', 'mod']).botRoleFor('m').id, 'mod');
  assert.equal(guildWithRoles(ROLES, ['g', 'member']).botRoleFor('m').id, 'member');
});

// The reported scenario, as a moderation bot built on the SDK would see it: @all (0), a top role
// at position 1, and an auto-assigned default role at position 15 that every member holds.
const REPORTED = [{ id: 'g', position: 0 }, { id: 'top', position: 1 }, { id: 'default15', position: 15 }];

function mutePlan(manager, invokerId, targetId) {
  const invoker = manager.botRoleFor(invokerId);
  const target = manager.botRoleFor(targetId);
  return {
    // Jubbio-correct check: the invoker's top role must be strictly more senior than the target's.
    sdkAllows: !!invoker && (!target || invoker.comparePositionTo(target) > 0),
    // A raw "bigger number is higher" check, which produced "target is higher or equal" for every ranked member.
    rawNumberBlocks: !!target && !!invoker && target.position >= invoker.position,
  };
}

function reportedGuild() {
  const guild = { id: 'g', client: { rest: {} }, members: { cache: new Map([
    ['admin', { roles: ['top', 'default15'] }],      // invoker: top role + the default role
    ['member', { roles: ['default15'] }],            // target: only the default position 15 role
    ['plain', { roles: ['g'] }],                     // target whose only role is @all
  ]) } };
  const manager = new RoleManager(guild);
  for (const r of REPORTED) manager._add({ id: r.id, name: r.id, position: r.position });
  return manager;
}

test('reported scenario: position 1 invoker may moderate a member holding only the position 15 default role', () => {
  const plan = mutePlan(reportedGuild(), 'admin', 'member');
  assert.equal(plan.sdkAllows, true);
  // Documents the pitfall: comparing raw numbers as if bigger meant higher blocks this valid mute.
  assert.equal(plan.rawNumberBlocks, true);
});

test('reported scenario: an @all-only target is allowed', () => {
  assert.equal(mutePlan(reportedGuild(), 'admin', 'plain').sdkAllows, true);
});

test('reported scenario: a position 15 member cannot moderate the position 1 invoker', () => {
  assert.equal(mutePlan(reportedGuild(), 'member', 'admin').sdkAllows, false);
});
