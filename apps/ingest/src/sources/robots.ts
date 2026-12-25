// Reads the part of a robots.txt that applies to us. Our reader is not one of the named crawlers, so that is
// the group for its own name if there is one, else the group for "*".

export type IsAllowed = (path: string) => boolean;

export function parseRobots(text: string, agent: string): IsAllowed {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let agentsOpen = false;
  for (const line of text.split(/\r?\n/)) {
    const [, field, value] = /^\s*([\w-]+)\s*:\s*([^#]*)/.exec(line) ?? [];
    if (!field) continue;
    const name = field.toLowerCase();
    const v = value!.trim();
    if (name === "user-agent") {
      if (!agentsOpen) groups.push({ agents: [], rules: [] });
      groups.at(-1)!.agents.push(v.toLowerCase());
      agentsOpen = true;
    } else if (name === "allow" || name === "disallow") {
      agentsOpen = false;
      if (v && groups.length > 0) groups.at(-1)!.rules.push({ allow: name === "allow", path: v });
    }
  }
  const named = groups.filter((g) => g.agents.includes(agent.toLowerCase()));
  const rules = (named.length > 0 ? named : groups.filter((g) => g.agents.includes("*"))).flatMap((g) => g.rules);

  // The longest matching rule wins, and "allow" wins a tie.
  return (path) => {
    let best = { allow: true, length: -1 };
    for (const rule of rules) {
      const { length } = rule.path;
      if (matches(rule.path, path) && (length > best.length || (length === best.length && rule.allow))) {
        best = { allow: rule.allow, length };
      }
    }
    return best.allow;
  };
}

function matches(rule: string, path: string): boolean {
  const pattern = rule.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\$(?!$)/g, "\\$");
  return new RegExp(`^${pattern}`).test(path);
}
