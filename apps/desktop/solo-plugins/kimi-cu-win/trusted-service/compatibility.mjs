import { failure } from "./wire.mjs";

function releaseVersion(value, allowTestVersion = false) {
  if (typeof value !== "string" || value.length > 128) return null;
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[1-9]\d*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  if (!match || (match[4] && !allowTestVersion)) return null;
  return { parts: match.slice(1, 4).map(BigInt), prerelease: Boolean(match[4]) };
}

export function supportsAdministratorMode(version) {
  const actual = releaseVersion(version, true);
  if (!actual) return false;
  const [major, minor, patch] = actual.parts;
  // The switch first shipped in 0.3.10-1, before the stable 0.3.10 release.
  return major > 0n || minor > 3n || (minor === 3n && patch >= 10n);
}

export function validateMinimumRuntimeVersion(value) {
  const parsed = releaseVersion(value);
  if (!parsed) {
    throw failure(
      "KIMI_CU_INVALID_CONFIG",
      "KimiCU trusted service requires minimum_runtime_version as a release version (major.minor.patch); repair the plugin installation",
    );
  }
  return parsed.parts;
}

export function assertRuntimeCompatible(status, minimumVersion) {
  const minimum = validateMinimumRuntimeVersion(minimumVersion);
  const actualVersion = status?.version;
  const actual = releaseVersion(actualVersion, true);
  const recovery = "Follow the kimi-cu Skill and documentation to install the latest Agent runtime, then call CU again.";
  if (!actual) {
    throw failure(
      "KIMI_CU_RUNTIME_VERSION_UNKNOWN",
      `Connected KimiCU Agent did not report a valid release or -N test version; required >= ${minimumVersion}. ${recovery}`,
    );
  }
  for (let index = 0; index < minimum.length; index += 1) {
    if (actual.parts[index] > minimum[index]) return;
    if (actual.parts[index] < minimum[index]) {
      throw failure(
        "KIMI_CU_RUNTIME_TOO_OLD",
        `Connected KimiCU Agent version ${actualVersion}; required >= ${minimumVersion}. ${recovery}`,
      );
    }
  }
  if (actual.prerelease) {
    throw failure("KIMI_CU_RUNTIME_TOO_OLD",
      `Connected KimiCU Agent version ${actualVersion}; required >= ${minimumVersion}. ${recovery}`);
  }
}
