// Isolate OAuth from Supabase sign-in. No SDK, analytics or third-party resources here.
(() => {
  const params = new URLSearchParams(location.search);
  history.replaceState(null, "", location.pathname);
  try {
    const pending = JSON.parse(sessionStorage.getItem("codi.connect.pending"));
    sessionStorage.removeItem("codi.connect.pending");
    let result = { failed: true };
    if (
      pending && pending.until > Date.now() &&
      pending.state === params.get("state") &&
      params.get("code") && !params.has("error")
    ) {
      result = { ...pending, code: params.get("code") };
    }
    sessionStorage.setItem("codi.connect.return", JSON.stringify(result));
    location.replace("./#/social");
  } catch {
    document.querySelector("p").textContent =
      "Hãy cho phép lưu dữ liệu trang rồi quay lại CODI để kết nối lại.";
  }
})();
