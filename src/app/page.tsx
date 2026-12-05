import { redirect } from "next/navigation";

// The app opens on the overview: what needs doing now, open amounts, drafts.
export default function HomePage() { redirect("/dashboard"); }
