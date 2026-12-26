import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router";
import { App } from "./App.js";
import { BrandProvider } from "./lib/brand.js";
import "./styles/tokens.css";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrandProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </BrandProvider>
    </QueryClientProvider>
  </StrictMode>,
);
