"use client";

import { Header } from "@/components/layout/header";
import { Sidebar } from "@/components/layout/sidebar";
import { ChatProvider } from "@/context/chat-context";
import { WorkspaceProvider } from "@/context/workspace-context";
import { AuthGuard } from "@/components/auth/auth-guard";
import { useAuth } from "@/context/auth-context";
import { useEffect } from "react";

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
        <div key={`dash-layout-${userKey}`} className="flex flex-col h-dvh overflow-hidden bg-background">
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-primary-foreground"
          >
            Skip to main content
          </a>
          <Header />
          <div className="flex flex-1 min-h-0 overflow-hidden">
            <Sidebar />
            <main
              id="main-content"
              className="flex-1 min-h-0 overflow-hidden p-2.5 sm:p-3.5 lg:p-4 2xl:p-6 flex flex-col min-w-0"
            >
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
