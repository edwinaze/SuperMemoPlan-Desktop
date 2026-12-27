// Only the Android app serves packaged assets from this reserved WebView origin.
export const mobile = location.origin === "https://appassets.androidplatform.net";
export const vault = mobile ? (window as Window & { PlanVault?: {
  read(scope: string): string | null;
  write(scope: string, data: string): boolean;
  remove(scope: string): boolean;
} }).PlanVault : undefined;
