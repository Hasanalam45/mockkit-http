/**
 * Launch switch for paid features.
 *
 * `false` = free-only release: the Pro flags (`--persist`, `--auth`, `--seed`,
 * `--license`) and the `license` command still work in code but are hidden
 * from `--help`, never mentioned in output, and not documented. Flip to `true`
 * once GUMROAD_PRODUCT_ID is set in src/license.ts and the Pro tier is on sale;
 * scripts/check-release.mjs then also requires the product id.
 */
export const PRO_LAUNCHED = false;
