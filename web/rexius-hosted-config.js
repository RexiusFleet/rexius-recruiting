// Production-only Recruiter configuration. Load after config.js and before app.js.
// The public anon key identifies the project; it grants no privileged access.
// Preserve other generated settings (such as emailSignIn), but use the hosted
// project for both native login and Rexius SSO. Do not install in local test builds.
(function () {
  "use strict";
  window.RECRUITER_CONFIG = Object.assign({}, window.RECRUITER_CONFIG || {}, {
    supabaseUrl: "https://hibjqcgitqtgmkurghlw.supabase.co",
    supabaseKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhpYmpxY2dpdHF0Z21rdXJnaGx3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI2OTMzMzQsImV4cCI6MjEwODI2OTMzNH0.XBY8jA6HoQVMSg_jefCgI3ac-wIU4Jo2ZwbHYqiMbPU"
  });
})();
