// Remote-site shell: never point webDir at a static export of the live app.
// The owner must confirm this placeholder identifier before store registration.
// No CLI type import until app:install-tooling can resolve the official packages.
const config = {
  appId: 'com.neoloong.immigrantos',
  appName: 'Immigrant OS',
  webDir: 'mobile/www',
  server: {
    url: 'https://immigrantos.com',
    cleartext: false,
    // The site lives on the public immigrantos.com domain with its own
    // branded email-code sign-in on the same origin. (The old workers.dev
    // host sat behind Cloudflare Access, which is why the app used to open
    // on a Cloudflare login page.) Sign-in is same-origin navigation, so
    // only the site's own host needs to stay inside the WebView:
    // - immigrantos.com: landing, branded sign-in, and the app itself
    // Exact hosts only (no wildcards): allowed hosts also get bridge access.
    allowNavigation: [
      'immigrantos.com',
    ],
  },
  backgroundColor: '#f8f9f6',
  plugins: {
    LocalNotifications: {
      // Android status-bar icon (res/drawable, no extension); without
      // this the plugin falls back to the system info icon.
      smallIcon: 'ic_stat_immigrant_os',
    },
  },
};

export default config;
