export interface BundledPackage {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly text: string;
}
export function bundledPackageDirs(inputs: Readonly<Record<string, unknown>>): string[];
export function readBundledPackages(root: string, dirs: readonly string[]): Promise<BundledPackage[]>;
export function renderNotices(product: string, packages: readonly BundledPackage[]): string;
