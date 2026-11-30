import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Outlet, createRootRouteWithContext, useRouter, HeadContent, Scripts, Link } from "@tanstack/react-router";
import { Toaster } from "@/components/ui/sonner";
import { AuthProvider } from "@/hooks/use-auth";
import { ActiveBranchProvider } from "@/hooks/use-active-branch";
import appCss from "../styles.css?url";
import { useEffect } from "react";
import type { ErrorComponentProps } from "@tanstack/react-router";

function NotFoundComponent() {
  return (
    <div className="relative flex min-h-screen items-center justify-center bg-background px-4 ember-glow">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-display text-primary">404</h1>
        <h2 className="mt-4 text-xl font-semibold">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">This page doesn't exist or has been moved.</p>
        <Link to="/" className="mt-6 inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">Go home</Link>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold">Something went wrong</h1>
        <p className="mt-2 text-sm text-muted-foreground">{message}</p>
        <button onClick={() => { router.invalidate(); reset(); }} className="mt-6 inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">Try again</button>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Angaar Kitchen — Restaurant Management" },
      { name: "description", content: "Premium restaurant management & POS for Angaar Kitchen." },
      { property: "og:title", content: "Angaar Kitchen — Restaurant Management" },
      { name: "twitter:title", content: "Angaar Kitchen — Restaurant Management" },
      { property: "og:description", content: "Premium restaurant management & POS for Angaar Kitchen." },
      { name: "twitter:description", content: "Premium restaurant management & POS for Angaar Kitchen." },
      { property: "og:image", content: "https://pub-bb2e103a32db4e198524a2e9ed8f35b4.r2.dev/7b79fe18-10f7-4e8b-8355-7b29b9975acc/id-preview-8aa33714--4d7fbe36-c9ab-409f-861c-6a644fe9eb52.lovable.app-1778433876417.png" },
      { name: "twitter:image", content: "https://pub-bb2e103a32db4e198524a2e9ed8f35b4.r2.dev/7b79fe18-10f7-4e8b-8355-7b29b9975acc/id-preview-8aa33714--4d7fbe36-c9ab-409f-861c-6a644fe9eb52.lovable.app-1778433876417.png" },
      { name: "twitter:card", content: "summary_large_image" },
      { property: "og:type", content: "website" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      { rel: "stylesheet", href: "https://fonts.googleapis.com/css2?family=Playfair+Display:wght@500;600;700;800&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@500;600&display=swap" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <head><HeadContent /></head>
      <body>{children}<Scripts /></body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  useEffect(() => {
    const hostname = window.location.hostname;
    const isCareersDomain = hostname.startsWith("careers.");
    const isPOSDomain = hostname === 'pos.angaarkitchen.com';
    const isVercelOperationsHost = hostname.endsWith(".vercel.app");
    const isRootPath = window.location.pathname === '/';
    if (isCareersDomain && isRootPath) {
      window.location.href = "/careers";
      return;
    }
    if ((isPOSDomain || isVercelOperationsHost) && isRootPath) {
      window.location.href = '/ops';
    }
  }, []);
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ActiveBranchProvider>
          <Outlet />
          <Toaster richColors position="top-right" />
        </ActiveBranchProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}
