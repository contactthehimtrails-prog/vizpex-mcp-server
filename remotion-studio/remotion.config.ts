import { Config } from '@remotion/cli/config';

Config.setVideoImageFormat('jpeg');
Config.setOverwriteOutput(true);
Config.setConcurrency(2);

// Reuse a locally installed Chrome/Chromium (e.g. chrome-headless-shell) instead of downloading one.
const browserExecutable = process.env.VIZPEX_BROWSER_EXECUTABLE ?? process.env.REMOTION_BROWSER_EXECUTABLE;
if (browserExecutable) {
  Config.setBrowserExecutable(browserExecutable);
}
