// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// What is wrong with a page, for browser_audit: against the accessibility rules of axe-core, against what
// search engines and browsers ask of a page, and what Chrome itself has to say about it.
//
// The functions named ...Fn run in the page, in a script world of ours. They stand alone: whatever they need
// is given to them.

import { AUDIT_LIMITS } from "./constants.js";
import { boundedText } from "./utils.js";

// Runs axe on the document it is called in, and says which frames are in there for the same to be done to:
// each by the selector of its element, with what axe has to know of it. The outermost document keeps what was
// found for finishAxeFn; the others hand it over.
export const runAxeFn = async function (context, options, outermost) {
  const { axe } = globalThis;
  axe.configure({ noHtml: true });
  const frames = axe.utils
    .getFrameContexts(context, options)
    .map(({ frameSelector, frameContext }) => ({
      selector: frameSelector,
      context: frameContext,
    }));
  const partial = await axe.runPartial(context, options);
  // In what it finds axe has a frame by another selector.
  frames.forEach((frame, i) => {
    frame.steps = partial.frames[i].selector;
  });
  if (outermost) {
    globalThis.ccmAuditOfPage = partial;
  }
  return JSON.stringify({ frames, partial: outermost ? null : partial });
};

// The element a selector of axe's is for: a list goes into a shadow root with each step.
export const frameElementExpression = (selector) =>
  "globalThis.axe.utils.shadowSelect(" + JSON.stringify(selector) + ")";

// What axe makes of all documents together, @p others being what runAxeFn gave for each frame, and null for one
// that was not looked at, in the order they are in. Of each rule that is broken: how often, and @p examples
// of the elements.
export const finishAxeFn = async function (others, options, examples) {
  const { axe, ccmAuditOfPage } = globalThis;
  const all = [ccmAuditOfPage, ...others.map((each) => JSON.parse(each))];
  const found = await axe.finishRun(all, options);
  const reduced = (rule) => ({
    rule: rule.id,
    impact: rule.impact,
    help: rule.help,
    help_url: rule.helpUrl.replace(/\?.*$/, ""),
    tags: rule.tags,
    elements: rule.nodes.length,
    examples: rule.nodes.slice(0, examples).map((node) => ({
      target: node.target,
      any: node.any.map(({ message }) => message),
      all: [...node.all, ...node.none].map(({ message }) => message),
    })),
  });
  return JSON.stringify({
    version: axe.version,
    failed: found.violations.map(reduced),
    unsure: found.incomplete.map(reduced),
    passed: found.passes.map(({ id }) => id),
    not_applicable: found.inapplicable.length,
  });
};

// Leaves nothing of axe in the page's memory.
export const forgetAxeFn = function () {
  delete globalThis.axe;
  delete globalThis.ccmAuditOfPage;
};

// Each of @p selectors as @p name, a function called on the element, has it; "" for one that is gone.
export const nameElementsFn = function (selectors, name) {
  return selectors.map((selector) => {
    const element = globalThis.axe.utils.shadowSelect(selector);
    return element ? name.call(element) : "";
  });
};

// What the page says of itself, for pageChecks. @p ours are the ids of what is drawn on it by us.
export const pageFactsFn = function (ours, name, limits) {
  const own = (element) =>
    ours.some((id) => element.closest("#" + CSS.escape(id)));
  const all = (selector) =>
    [...document.querySelectorAll(selector)].filter((each) => !own(each));
  const say = (element) => name.call(element);
  const some = (elements) => ({
    count: elements.length,
    examples: elements.slice(0, limits.examples).map(say),
  });
  const metas = (names) =>
    all("meta[name]").filter((meta) =>
      names.includes(meta.name.trim().toLowerCase()),
    );
  const contents = (names) =>
    metas(names).map((meta) => meta.content.trim().slice(0, limits.chars));
  const linksOf = (rel) =>
    all("link[rel]").filter((link) => link.relList.contains(rel));
  const shown = (element) =>
    element.checkVisibility({ visibilityProperty: true });

  const anchors = all("a").filter(shown);
  const isScript = (href) => /^\s*javascript:/i.test(href);
  const uncrawlable = anchors.filter((a) => {
    const href = a.getAttribute("href");
    if (a.getAttribute("role") || a.id || a.name) {
      return href !== null && isScript(href);
    }
    return href === null || href.trim() === "" || isScript(href);
  });
  const elsewhere = anchors.filter(
    (a) =>
      /^https?:$/.test(a.protocol) &&
      a.href.split("#")[0] !== location.href.split("#")[0] &&
      !a.relList.contains("nofollow"),
  );
  const said = (a) =>
    (
      a.getAttribute("aria-label") ||
      a.innerText ||
      [...a.querySelectorAll("img[alt]")].map((img) => img.alt).join(" ")
    )
      .replace(/[\s\u00bb\u203a\u2192>.\u2026]+/g, " ")
      .trim()
      .toLowerCase();
  const vague = elsewhere.filter((a) => limits.vague.includes(said(a)));

  const images = all("img").filter((img) => shown(img) && img.currentSrc);
  const loaded = images.filter((img) => img.complete);
  const drawn = loaded
    .map((img) => {
      const style = getComputedStyle(img);
      const side = (names) =>
        names.reduce((sum, each) => sum + (parseFloat(style[each]) || 0), 0);
      return {
        img,
        fit: style.objectFit,
        // Without its padding, and before a transform has its way with it.
        width: img.clientWidth - side(["paddingLeft", "paddingRight"]),
        height: img.clientHeight - side(["paddingTop", "paddingBottom"]),
        vector: /\.svg(?:[?#]|$)|^data:image\/svg/i.test(img.currentSrc),
      };
    })
    .filter(
      ({ img, width, height }) =>
        img.naturalWidth > 0 && width >= 1 && height >= 1,
    );
  const bitmaps = drawn.filter(({ vector }) => !vector);
  const DISTORTED = 0.05;
  const distorted = drawn.filter(({ img, fit, width, height }) => {
    // Half a pixel more or less is rounding.
    const wanted = (width * img.naturalHeight) / img.naturalWidth;
    return fit === "fill" && Math.abs(height - wanted) > 1 + DISTORTED * wanted;
  });
  const dots = Math.min(devicePixelRatio, 2);
  const blurred = bitmaps.filter(
    ({ img, width, height }) =>
      width * height > 4096 &&
      img.naturalWidth * img.naturalHeight < 0.75 * width * height,
  );
  const oversized = bitmaps.filter(
    ({ img, width, height }) =>
      img.naturalWidth * img.naturalHeight >
      4 * width * height * dots * dots + 65536,
  );

  const navigation = performance.getEntriesByType("navigation")[0];
  return JSON.stringify({
    url: location.href.slice(0, limits.urlChars),
    secure: isSecureContext,
    title: document.title.trim().slice(0, limits.chars),
    status: navigation ? navigation.responseStatus : 0,
    doctype: document.doctype ? document.doctype.name : null,
    quirks: document.compatMode !== "CSS1Compat",
    charset: document.characterSet,
    descriptions: contents(["description"]),
    robotsMeta: contents(["robots", "googlebot"]),
    viewport: contents(["viewport"]),
    canonicals: linksOf("canonical").map((link) =>
      (link.getAttribute("href") || "").slice(0, limits.urlChars),
    ),
    languages: linksOf("alternate")
      .filter((link) => link.hasAttribute("hreflang"))
      .slice(0, limits.languages)
      .map((link) => ({
        code: link.hreflang,
        href: (link.getAttribute("href") || "").slice(0, limits.urlChars),
      })),
    policies: all("meta[http-equiv]")
      .filter((meta) => /^content-security-policy$/i.test(meta.httpEquiv))
      .map((meta) => meta.content),
    data: all('script[type="application/ld+json"]').map((script) => {
      try {
        JSON.parse(script.textContent);
        return null;
      } catch (error) {
        return String(error.message).slice(0, limits.chars);
      }
    }),
    insecure: [
      ...new Set(
        performance
          .getEntriesByType("resource")
          .map((entry) => entry.name)
          .filter((address) => address.startsWith("http:")),
      ),
    ].map((address) => address.slice(0, limits.urlChars)),
    anchors: anchors.length,
    uncrawlable: some(uncrawlable),
    vague: some(vague),
    images: images.length,
    broken: some(loaded.filter((img) => img.naturalWidth === 0)),
    distorted: some(distorted.map(({ img }) => img)),
    blurred: some(blurred.map(({ img }) => img)),
    oversized: some(oversized.map(({ img }) => img)),
  });
};

const IMPACTS = ["critical", "serious", "moderate", "minor"];
const HTTP_ERROR = 400;
const SERVER_ERROR = 500;

// "1.4.3 AA" for the tags wcag2aa and wcag143.
function criteriaOf(tags) {
  const level = tags
    .map((tag) => /^wcag2[12]?(a{1,3})$/.exec(tag))
    .find(Boolean);
  const numbers = tags
    .map((tag) => /^wcag(\d)(\d)(\d+)$/.exec(tag))
    .filter(Boolean)
    .map(([, ...digits]) => digits.join("."));
  return numbers.map((number) =>
    level ? `${number} ${level[1].toUpperCase()}` : number,
  );
}

// axe has an element as the way to it: its frame's element first, that frame's next, and the element last.
// Each step is a selector, or a list of them through shadow roots.
const written = (step) => (Array.isArray(step) ? step.join(" >>> ") : step);

// What is said of an element that breaks a rule: everything in @p all, and one of @p any.
function whyOf({ any, all }) {
  const parts = [...all];
  if (any.length > 0) {
    parts.push(
      any.length > 1 ? "needs one of: " + any.join("; ") : any.join(""),
    );
  }
  return boundedText(parts.join("; "), AUDIT_LIMITS.why);
}

// The report on rules of axe's that are broken, the worst first. What is wrong is told once where it is the
// same with each element. @p elements collects the examples, to be named.
function brokenRules(rules, elements, detailed) {
  const worst = ({ impact }) =>
    IMPACTS.includes(impact) ? IMPACTS.indexOf(impact) : IMPACTS.length;
  return rules
    .slice()
    .sort((a, b) => worst(a) - worst(b) || b.elements - a.elements)
    .map((rule) => {
      const whys = rule.examples.map(whyOf);
      const same = whys.every((why) => why === whys[0]);
      const criteria = criteriaOf(rule.tags);
      const examples = rule.examples.map(({ target }, i) => {
        const frame = target.slice(0, -1).map(written);
        const example = {
          selector: boundedText(written(target.at(-1)), AUDIT_LIMITS.selector),
          ...(frame.length > 0
            ? {
                in_frame: boundedText(frame.join(" > "), AUDIT_LIMITS.selector),
              }
            : {}),
          ...(same ? {} : { why: whys[i] }),
        };
        elements.push({ target, example });
        return example;
      });
      return {
        rule: rule.rule,
        ...(rule.impact ? { impact: rule.impact } : {}),
        help: rule.help,
        ...(criteria.length > 0 ? { wcag: criteria } : { best_practice: true }),
        ...(detailed ? { help_url: rule.help_url } : {}),
        elements: rule.elements,
        ...(same && whys[0] ? { why: whys[0] } : {}),
        examples,
      };
    });
}

// The report on accessibility from what finishAxeFn gave: { report, elements }, the examples being of
// { target, example }.
export function accessibilityReport(found, detailed) {
  const elements = [];
  const report = {
    checked_by: "axe-core " + found.version,
    failed: brokenRules(found.failed, elements, detailed),
    check_by_hand: brokenRules(found.unsure, elements, detailed),
    passed: found.passed.length,
    not_applicable: found.not_applicable,
  };
  return { report, elements };
}

// The rules of robots.txt for whoever is not named in it, and what is wrong with it.
export function readRobotsTxt(text, path) {
  const KNOWN =
    /^(?:user-agent|disallow|allow|sitemap|crawl-delay|host|clean-param|noindex|request-rate|visit-time|content-signal|content-usage)$/;
  const problems = [];
  const rules = [];
  let group = null;
  let naming = false;
  text.split(/\r\n|\r|\n/).forEach((line, i) => {
    const said = line
      .replace(/^\ufeff/, "")
      .replace(/#.*$/, "")
      .trim();
    if (!said) {
      return;
    }
    const at = said.indexOf(":");
    const field = said.slice(0, at).trim().toLowerCase();
    const value = said.slice(at + 1).trim();
    const wrong = (why) => problems.push(`line ${i + 1}: ${why}`);
    if (at < 0) {
      wrong("is no rule: " + boundedText(said, AUDIT_LIMITS.robotsLine));
      return;
    }
    if (!KNOWN.test(field)) {
      wrong("unknown rule " + boundedText(field, AUDIT_LIMITS.robotsLine));
      return;
    }
    if (field === "user-agent") {
      if (!naming) {
        group = { everyone: false };
      }
      naming = true;
      group.everyone ||= value === "*";
      return;
    }
    if (field === "sitemap") {
      if (!/^https?:\/\/[^/]/i.test(value)) {
        wrong("a sitemap needs a full address");
      }
      return;
    }
    if (field !== "allow" && field !== "disallow") {
      return;
    }
    naming = false;
    if (!group) {
      wrong(field + " comes before any user-agent");
    } else if (value && !/^[/*]/.test(value)) {
      wrong(field + ' has to begin with "/" or "*"');
    } else if (value && group.everyone) {
      rules.push({ allow: field === "allow", value });
    }
  });
  // The longest rule that fits decides, and of two as long the one that allows.
  const fits = ({ value }) => {
    const end = value.endsWith("$");
    const parts = (end ? value.slice(0, -1) : value).split("*");
    let from = 0;
    for (const [i, part] of parts.entries()) {
      const last = end && i === parts.length - 1;
      const found = last ? path.length - part.length : path.indexOf(part, from);
      if (
        found < from ||
        (i === 0 && found !== 0) ||
        !path.startsWith(part, found)
      ) {
        return false;
      }
      from = found + part.length;
    }
    return !end || from === path.length;
  };
  const decides = rules
    .filter(fits)
    .sort(
      (a, b) =>
        b.value.length - a.value.length || Number(b.allow) - Number(a.allow),
    )[0];
  return { problems, disallows: Boolean(decides) && !decides.allow };
}

function languageProblem({ code, href }) {
  if (!/^https?:\/\/[^/]/i.test(href)) {
    return `${code || '""'} has no full address`;
  }
  if (code.toLowerCase() === "x-default") {
    return "";
  }
  try {
    const { language, region } = new Intl.Locale(code);
    const known = (type, of) => {
      const names = new Intl.DisplayNames("en", { type, fallback: "none" });
      return !/^unknown/i.test(names.of(of) || "unknown");
    };
    if (!known("language", language)) {
      return `${code}: no such language`;
    }
    return region && !known("region", region) ? `${code}: no such region` : "";
  } catch (_e) {
    return `${code || '""'} is no language code`;
  }
}

function canonicalProblem(canonicals, url) {
  if (canonicals.length === 0) {
    return "";
  }
  const [first] = canonicals;
  if (new Set(canonicals).size > 1) {
    return "the page names several: " + canonicals.join(", ");
  }
  if (!/^https?:\/\/[^/]/i.test(first) || !URL.canParse(first)) {
    return `${first || '""'} is no full address`;
  }
  const [named, page] = [new URL(first), new URL(url)];
  if (named.pathname === "/" && !named.search && page.pathname !== "/") {
    return `${first} is the front page of the site, not this page`;
  }
  return "";
}

const isLocal = (url) =>
  /^(?:localhost|.*\.localhost|127(?:\.\d+){3}|\[::1\])$/.test(
    new URL(url).hostname,
  );

const listed = (problems) =>
  boundedText(
    problems.slice(0, AUDIT_LIMITS.examples).join("; "),
    AUDIT_LIMITS.why,
  ) +
  (problems.length > AUDIT_LIMITS.examples
    ? ` and ${problems.length - AUDIT_LIMITS.examples} more`
    : "");

// A check that holds has no `found`. One that nothing can be said of is given as null.
const elementsCheck = (check, help, { count, examples }) => ({
  check,
  help,
  ...(count > 0
    ? { found: count === 1 ? "1 element" : `${count} elements`, examples }
    : {}),
});

function searchChecks(facts, { headers, robots }) {
  const { url } = facts;
  const said = headers && headers["x-robots-tag"];
  const hides = [...facts.robotsMeta, ...(said ? [said] : [])].find((value) =>
    /(?:^|[\s,:])(?:noindex|none)(?:$|[\s,])/i.test(value),
  );
  const { pathname, search } = new URL(url);
  const rules =
    robots && robots.status < HTTP_ERROR && !/html/i.test(robots.type)
      ? readRobotsTxt(robots.text, pathname + search)
      : null;
  const wrongData = facts.data.filter(Boolean);
  const languages = facts.languages.map(languageProblem).filter(Boolean);
  const { status } = facts;
  let robotsFound = "";
  if (rules && rules.problems.length > 0) {
    robotsFound = listed(rules.problems);
  } else if (robots && robots.status >= SERVER_ERROR) {
    robotsFound = `the server answers ${robots.status}; crawlers then leave the site alone`;
  } else if (robots && robots.status < HTTP_ERROR && !rules) {
    robotsFound = "the server gives a web page for it";
  }
  let indexable = "";
  if (hides) {
    indexable = `the page asks for "${boundedText(hides, AUDIT_LIMITS.why)}"`;
  } else if (rules && rules.disallows) {
    indexable = "robots.txt disallows this address";
  }
  return [
    {
      check: "document-title",
      help: "The page needs a title",
      found: facts.title ? "" : "it has none",
    },
    {
      check: "meta-description",
      help: "Results show the page's description",
      found: facts.descriptions.some(Boolean) ? "" : "it has none",
    },
    status
      ? {
          check: "http-status-code",
          help: "Only a page served without an error is listed",
          found: status >= HTTP_ERROR ? `the server answered ${status}` : "",
        }
      : null,
    {
      check: "is-crawlable",
      help: "The page may be kept out of search results",
      found: indexable,
    },
    robots
      ? {
          check: "robots-txt",
          help: "Crawlers must be able to read robots.txt",
          found: robotsFound,
        }
      : null,
    elementsCheck(
      "crawlable-anchors",
      "A link is followed by its href, which has to be an address",
      facts.uncrawlable,
    ),
    elementsCheck(
      "link-text",
      "The words of a link should say where it goes",
      facts.vague,
    ),
    {
      check: "canonical",
      help: "rel=canonical names this page's one full address",
      found: canonicalProblem(facts.canonicals, url),
    },
    {
      check: "hreflang",
      help: "Each translation needs a language code and a full address",
      found: listed(languages),
    },
    {
      check: "structured-data",
      help: "JSON-LD has to be JSON",
      found: listed(wrongData),
    },
  ];
}

// Which scripts nobody meant to run a policy lets run all the same, by its rule for them; "" for none.
function scriptsLetIn(rule) {
  if (!rule) {
    return "it says nothing of scripts";
  }
  if (/'strict-dynamic'/i.test(rule)) {
    return "";
  }
  if (/'unsafe-inline'/i.test(rule) && !/'(?:nonce|sha\d+)-/i.test(rule)) {
    return "it lets any script in the page run ('unsafe-inline')";
  }
  const [, ...sources] = rule.toLowerCase().split(/\s+/);
  const open = sources.find((each) => /^(?:\*|https?:|data:)$/.test(each));
  return open ? `it lets scripts of any site run (${open})` : "";
}

function practiceChecks(facts, { headers, errors }) {
  const { url, insecure } = facts;
  const local = isLocal(url);
  let unsafe = "";
  if (url.startsWith("http:") && !local) {
    unsafe = "the page itself is not";
  } else if (url.startsWith("https:") && insecure.length > 0) {
    unsafe = listed(insecure);
  }
  const [viewport] = facts.viewport;
  let narrow = "";
  if (viewport === undefined) {
    narrow = "it has none, so phones show it at the width of a desktop";
  } else if (!/(?:^|[\s,;])(?:width|initial-scale)\s*=/i.test(viewport)) {
    narrow = `"${boundedText(viewport, AUDIT_LIMITS.why)}" sets no width`;
  }
  const checks = [
    {
      check: "is-on-https",
      help: "Everything should come over HTTPS",
      found: unsafe,
    },
    {
      check: "doctype",
      help: "Without <!doctype html> the page is laid out by the rules of old browsers",
      found: facts.quirks
        ? facts.doctype
          ? "its doctype is an old one"
          : "it has none"
        : "",
    },
    {
      check: "charset",
      help: "The page should be, and be declared, UTF-8",
      found: facts.charset === "UTF-8" ? "" : `it is read as ${facts.charset}`,
    },
    {
      check: "viewport",
      help: "Phones need a viewport meta tag with a width",
      found: narrow,
    },
    elementsCheck("image-broken", "The image did not load", facts.broken),
    elementsCheck(
      "image-aspect-ratio",
      "The image is drawn out of shape",
      facts.distorted,
    ),
    elementsCheck(
      "image-size-responsive",
      "The image has fewer pixels than it is shown with",
      facts.blurred,
    ),
    elementsCheck(
      "image-oversized",
      "The image is loaded far larger than it is shown",
      facts.oversized,
    ),
    {
      check: "errors-in-console",
      help: "See browser_console, level error",
      found: errors > 0 ? `${errors} logged` : "",
    },
  ];
  if (!headers) {
    return [...checks, null];
  }
  // Several policies hold together: what one of them forbids is forbidden.
  const sent = (headers["content-security-policy"] || "")
    .split(/[\n,]/)
    .filter((each) => each.trim());
  const directive = (policy, name) =>
    policy
      .split(";")
      .map((each) => each.trim())
      .find((each) => each.toLowerCase().split(/\s/)[0] === name);
  const policies = [...sent, ...facts.policies];
  const weaknesses = policies.map((policy) =>
    scriptsLetIn(
      directive(policy, "script-src") || directive(policy, "default-src"),
    ),
  );
  let weak = "";
  if (policies.length === 0) {
    weak = "it has none";
  } else if (weaknesses.every(Boolean)) {
    [weak] = weaknesses;
  }
  return [
    ...checks,
    {
      check: "csp-xss",
      help: "A Content-Security-Policy keeps injected scripts from running",
      found: weak,
    },
    {
      check: "clickjacking",
      help: "frame-ancestors or X-Frame-Options says who may show the page in a frame",
      found:
        sent.some((policy) => directive(policy, "frame-ancestors")) ||
        headers["x-frame-options"]
          ? ""
          : "neither is set",
    },
    {
      check: "content-type-options",
      help: "X-Content-Type-Options: nosniff keeps files from being taken for scripts",
      found: /nosniff/i.test(headers["x-content-type-options"] || "")
        ? ""
        : "it is not set",
    },
    ...(url.startsWith("https:") && !local
      ? [
          {
            check: "has-hsts",
            help: "Strict-Transport-Security keeps visitors on HTTPS",
            found: /max-age=0*[1-9]/i.test(
              headers["strict-transport-security"] || "",
            )
              ? ""
              : "it is not set",
          },
        ]
      : []),
  ];
}

const GROUPS = { search: searchChecks, practices: practiceChecks };

// The checks of one of the groups "search" and "practices": those that failed, and how many hold. @p seen has
// the headers the page came with, lower case, or null when it loaded before anyone was looking, how many errors
// it logged, and what the site's robots.txt is, or null.
export function pageChecks(group, facts, seen, rule) {
  const all = GROUPS[group](facts, seen);
  const known = all.filter(
    (each) => each && (rule === undefined || each.check === rule),
  );
  const failed = known.filter(({ found }) => found);
  return {
    failed,
    passed: known.length - failed.length,
    ...(group === "practices" && !seen.headers && rule === undefined
      ? {
          not_checked:
            "The security headers: the page loaded before this tab was watched; browser_reload, then ask again.",
        }
      : {}),
  };
}

// Whether @p rule is one of the page checks, and of which group; "" when it is not.
export function groupOfCheck(rule) {
  return (Object.entries(PAGE_CHECKS).find(([, checks]) =>
    checks.includes(rule),
  ) || [""])[0];
}

const PAGE_CHECKS = {
  search: [
    "document-title",
    "meta-description",
    "http-status-code",
    "is-crawlable",
    "robots-txt",
    "crawlable-anchors",
    "link-text",
    "canonical",
    "hreflang",
    "structured-data",
  ],
  practices: [
    "is-on-https",
    "doctype",
    "charset",
    "viewport",
    "image-broken",
    "image-aspect-ratio",
    "image-size-responsive",
    "image-oversized",
    "errors-in-console",
    "csp-xss",
    "clickjacking",
    "content-type-options",
    "has-hsts",
  ],
};

// What tells two issues of one kind apart, as Chrome has it for each.
const KINDS_OF_ISSUE = [
  "errorType",
  "type",
  "contentSecurityPolicyViolationType",
  "resolutionStatus",
  "reason",
  "issueType",
  "styleSheetLoadingIssueReason",
  "propertyRuleIssueReason",
  "sharedDictionaryError",
  "elementAccessibilityIssueReason",
  "disallowedSelectDescendantsDetails",
  "error",
];

// Every value of @p details, however deep, with the name it has.
function* valuesIn(details) {
  for (const [name, value] of Object.entries(details || {})) {
    if (value !== null && typeof value === "object") {
      yield* valuesIn(value);
    } else {
      yield [name, value];
    }
  }
}

// How the tab was taken to another page is our doing, not the page's.
const OURS = "NavigationEntryMarkedSkippable";

const isAddress = (value) =>
  typeof value === "string" && /^(?:https?|wss?|blob|file):/i.test(value);

// What Chrome has against a page (its Issues panel), the same things counted together: { issues, hidden,
// nodes }, the last being the elements to name, as { node, session, put }. @p heard is a list of
// { issue, session }, and @p denies whether something of an address or a frame is not to be told.
export function issuesReport(heard, denies, limits = AUDIT_LIMITS.examples) {
  const groups = new Map();
  const nodes = [];
  let hidden = 0;
  for (const { issue, session } of heard) {
    const [details] = Object.values(issue.details || {});
    const values = [...valuesIn(details)];
    if (
      values.some(
        ([name, value]) =>
          (isAddress(value) && denies.address(value)) ||
          (/^frameId$/i.test(name) && denies.frame(value)),
      )
    ) {
      hidden += 1;
      continue;
    }
    const own = details || {};
    const cookie = [
      ...(own.cookieExclusionReasons || []),
      ...(own.cookieWarningReasons || []),
    ].join(", ");
    const kind =
      cookie ||
      (own.corsErrorStatus && own.corsErrorStatus.corsError) ||
      KINDS_OF_ISSUE.map((name) => own[name]).find(
        (value) => typeof value === "string",
      ) ||
      "";
    if (kind === OURS) {
      continue;
    }
    const code = String(issue.code).replace(/Issue$/, "");
    const key = code + " " + kind;
    if (!groups.has(key)) {
      groups.set(key, {
        issue: code,
        ...(kind ? { kind } : {}),
        count: 0,
        examples: [],
      });
    }
    const group = groups.get(key);
    group.count += 1;
    if (group.examples.length >= limits) {
      continue;
    }
    const place = own.sourceCodeLocation || own.location;
    const address = values.find(
      ([name, value]) => isAddress(value) && !/^(?:siteForCookies)$/.test(name),
    );
    const at =
      place && place.url
        ? `${boundedText(place.url, AUDIT_LIMITS.url)}:${(Number(place.lineNumber) || 0) + 1}`
        : "";
    const url =
      address && address[1] !== (place && place.url) ? address[1] : "";
    const example = {
      ...(url ? { url: boundedText(url, AUDIT_LIMITS.url) } : {}),
      ...(at ? { at } : {}),
      ...(own.cookie && own.cookie.name
        ? { cookie: boundedText(own.cookie.name, AUDIT_LIMITS.selector) }
        : {}),
      ...(own.violatedDirective ? { directive: own.violatedDirective } : {}),
    };
    if (own.violatingNodeId) {
      nodes.push({
        node: own.violatingNodeId,
        session,
        put: (name) => {
          example.element = name;
        },
      });
    }
    const same = JSON.stringify(example);
    if (
      own.violatingNodeId ||
      (same !== "{}" &&
        !group.examples.some((each) => JSON.stringify(each) === same))
    ) {
      group.examples.push(example);
    }
  }
  const issues = [...groups.values()]
    .map(({ examples, ...rest }) =>
      examples.length > 0 ? { ...rest, examples } : rest,
    )
    .sort((a, b) => b.count - a.count);
  return { issues, hidden, nodes };
}
