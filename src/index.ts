/**
 * Programmatic API for mockhttpkit. Most people use the `mockhttpkit` CLI instead.
 */
export { createApp, describeRoutes, type AppOptions, type AuthSimulation, type RouteInfo } from './app';
export { generateItems, loadSeedFile, populateStore } from './data';
export { generateObject, generateValue, fakerForField } from './generate';
export {
  verifyLicense,
  resolveLicenseKey,
  FileLicenseCache,
  MemoryLicenseCache,
  type LicenseStatus,
  type LicenseCache,
  type VerifyOptions,
} from './license';
export { loadSchemaFile, resourcesFromModule, resourceNameFromExport, type ResourceDefinition } from './schema';
export { startMockServer, ProFeatureError, type MockServerOptions, type RunningMockServer } from './server';
export { MemoryStore, type Item, type StoreSnapshot } from './store';
