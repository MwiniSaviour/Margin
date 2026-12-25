import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "app.margin.reader.phone",
  appName: "Margin",
  webDir: "dist",
  backgroundColor: "#171717",
  server: {
    androidScheme: "https",
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
  },
  ios: {
    contentInset: "always",
  },
  bundledWebRuntime: false,
};

export default config;
