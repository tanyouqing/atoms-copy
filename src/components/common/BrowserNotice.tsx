"use client";

import { useEffect, useState } from "react";

/**
 * 浏览器环境提示：禁用 Cookie 时项目无法归属到访客（打开工作台会 404），提前说清楚。
 * 只在检测到问题时渲染，正常浏览器不显示任何东西。
 */
export function BrowserNotice() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!navigator.cookieEnabled) setMsg("浏览器禁用了 Cookie：新建的项目无法保存和打开。请允许本站使用 Cookie 后刷新页面。");
  }, []);
  if (!msg) return null;
  return (
    <div role="alert" data-testid="browser-notice" className="fixed inset-x-0 top-0 z-[100] bg-amber-500 px-4 py-2 text-center text-sm font-medium text-black">
      {msg}
    </div>
  );
}
