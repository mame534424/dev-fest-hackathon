import { Greeting } from "./components/Greeting";
import { SearchPreview } from "./components/SearchPreview";

// Skeleton page (Tasks 1-2) plus a temporary search preview (Task 8). The chat arrives in Task 10.
export default function Home() {
  return (
    <main className="mx-auto flex max-w-md flex-col gap-2 p-6">
      <h1 className="text-xl font-semibold">Electronics Assistant</h1>
      <Greeting />
      <SearchPreview />
    </main>
  );
}
