"use client";

import { useEffect } from "react";
import { Header } from "@/components/layout/header";
import { PlatformBanners } from "@/components/layout/platform-banners";
import { Sidebar } from "@/components/layout/sidebar";
import { ChatProvider } from "@/context/chat-context";
import { WorkspaceProvider } from "@/context/workspace-context";
import { AuthGuard } from "@/components/auth/auth-guard";
import { useAuth } from "@/context/auth-context";

function DashboardContent({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const userKey = user?.id || "anonymous";

  useEffect(() => {
    const { documentElement: html, body } = document;
    const prev = [html.style.overflow, body.style.overflow];
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    return () => {
      html.style.overflow = prev[0];
      body.style.overflow = prev[1];
    };
  }, []);

  return (
    <WorkspaceProvider key={`ws-ctx-${userKey}`}>
      <ChatProvider key={`chat-ctx-${userKey}`}>
        <div
          key={`dash-layout-${userKey}`}
          className="flex h-dvh flex-col overflow-hidden bg-background"
        >
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:fixed focus:top-2.5 focus:left-2.5 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-1.5 focus:text-xs focus:font-medium focus:text-primary-foreground"
          >
            Skip to main content
          </a>
          <Header />
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <Sidebar />
            <main
              id="main-content"
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-0"
            >
              <PlatformBanners />
              {children}
            </main>
          </div>
        </div>
      </ChatProvider>
    </WorkspaceProvider>
  );
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <AuthGuard>
      <DashboardContent>{children}</DashboardContent>
    </AuthGuard>
  );
}
