// The privacy notice of a first visit, answered as a person would: "Necessary Only", and once more if the press was lost.
//
// The notice stands at the end of the page, in its flow, so it moves while the page above it still grows. When it moves
// between the press and the release of the mouse, the button gets no click and the notice stays. A person presses again;
// one press and a wait for the notice to go does not.

const notice = (page) => page.getByRole('heading', { name: 'We respect your privacy' });

/**
 * Presses until the notice is gone, five times at most.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<void>}
 */
export async function pressNecessaryOnly(page) {
  for (let press = 1; ; press++) {
    try {
      await page.getByRole('button', { name: 'Necessary Only' }).click({ timeout: 5_000 });
      await notice(page).waitFor({ state: 'hidden', timeout: 1_000 });
      return;
    } catch (error) {
      if (page.isClosed() || press === 5) throw error;
      if (!(await notice(page).isVisible())) return;
    }
  }
}

/**
 * Answers the notice whenever it stands in the way of an action or a check on this page.
 * @param {import('@playwright/test').Page} page
 */
export const answerPrivacyNotice = (page) => page.addLocatorHandler(notice(page), () => pressNecessaryOnly(page));
