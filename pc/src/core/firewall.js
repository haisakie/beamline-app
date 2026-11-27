'use strict';
// Windows Firewall: can TVs reach Beamline? Reads the output of
// `netsh advfirewall firewall show rule name=all dir=in verbose`, which
// needs no administrator rights.
//
// When Beamline first listens, Windows asks "Allow access?". Choosing Cancel
// leaves a *Block* rule for the program, and a block always wins over an
// allow, so adding an allow rule alone doesn't help. Those rules have to go.

function normPath(p) { return String(p || '').trim().replace(/\//g, '\\').toLowerCase(); }

// Rules are separated by blank lines; each line is "Field:   value".
// Field names are English on English Windows; on other languages we can only
// match the program path, so unknown = treat as "can't tell".
function parseRules(text) {
  const rules = [];
  for (const block of String(text || '').split(/\r?\n\s*\r?\n/)) {
    const r = {};
    for (const line of block.split(/\r?\n/)) {
      const m = /^([^:]+?):\s+(.*)$/.exec(line.trim());
      if (m) r[m[1].trim().toLowerCase()] = m[2].trim();
    }
    if (r['rule name']) rules.push(r);
  }
  return rules;
}

// { known, blocked, allowed, names }: is there a working allow rule for this
// program, and is anything blocking it?
function status(text, exePath) {
  const exe = normPath(exePath);
  const rules = parseRules(text);
  if (!rules.length) return { known: false, blocked: false, allowed: false, names: [] };
  let blocked = false; let allowed = false; const names = [];
  for (const r of rules) {
    if (normPath(r.program) !== exe) continue;
    if (r.enabled && !/^yes$/i.test(r.enabled)) continue;
    if (r.direction && !/^in$/i.test(r.direction)) continue;
    names.push(r['rule name']);
    if (/^block$/i.test(r.action || '')) blocked = true;
    else if (/^allow$/i.test(r.action || '')) allowed = true;
  }
  return { known: true, blocked, allowed, names };
}

// One administrator command that removes every rule for this program
// (including Windows' "Cancel" block rules) and allows it on every network.
function fixCommand(exePath) {
  const exe = String(exePath).replace(/"/g, '');
  return `netsh advfirewall firewall delete rule name=all program="${exe}" & ` +
    `netsh advfirewall firewall add rule name="Beamline (TV connections)" dir=in action=allow program="${exe}" enable=yes profile=any`;
}

module.exports = { parseRules, status, fixCommand };
