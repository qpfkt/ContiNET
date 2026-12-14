import "./style.css";
export const metadata = {
  title: "ContiNET",
  icons: { icon: "/mark.svg" },
  robots: { index: false, follow: false },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
