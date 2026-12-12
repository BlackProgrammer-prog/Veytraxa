import { NativeViewer } from "../viewers";
export default function Catalog() { return <main><h1>Catalog</h1><p>Point-cloud print, $20</p><button>View product details</button><details><summary>Open optional graphics</summary><NativeViewer deferred /></details></main>; }
