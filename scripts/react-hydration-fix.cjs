// A webpack loader (see next.config.ts) that adds one fix from React 19.3 to the copy of React inside Next.js 15.
//
// The App Router uses that copy, from August 2025, not the react-dom in package.json. When a page's scripts start
// before all of the page has arrived, React may have to wait for a child of an element it has already matched to the
// HTML, and then starts that element again. The old copy went on from inside the element instead of from the element
// itself, so nothing matched: React error #418, and the whole page was drawn again in the browser.
//
// Next.js 16 has the fix. The build stops when the code to change isn't there, so this can't quietly stop working:
// after an upgrade, take this file and the `webpack` part of next.config.ts out.

const BEFORE = `    case 5:
      resetHooksOnUnwind(next);
    default:`;

// As in react-dom 19.3.1, replaySuspendedUnitOfWork.
const AFTER = `    case 5:
      resetHooksOnUnwind(next);
      var fiber = next;
      fiber === hydrationParentFiber &&
        (isHydrating
          ? (popToNextHostParent(fiber),
            5 === fiber.tag &&
              null != fiber.stateNode &&
              (nextHydratableInstance = fiber.stateNode))
          : (popToNextHostParent(fiber), (isHydrating = !0)));
    default:`;

module.exports = function reactHydrationFix(source) {
  const code = source.replace(/\r\n/g, "\n");
  if (code.split(BEFORE).length !== 2) {
    throw new Error("scripts/react-hydration-fix.cjs doesn't fit this version of Next.js. If it is 16 or later, remove the fix (see the top of that file).");
  }
  return code.replace(BEFORE, () => AFTER);
};
