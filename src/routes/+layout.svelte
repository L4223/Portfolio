<script lang="ts">
	import NavBar from '$lib/components/common/nav-bar/nav-bar.svelte';
	import 'virtual:uno.css';
	import '../app.css';
	import '../markdown.css';
	import { ModeWatcher } from 'mode-watcher';
	import { language } from '$lib/stores/language';
	import Companion from '$lib/components/3d/Companion.svelte';
	import Chat from '$lib/components/chat/chat.svelte';

	$effect(() => {
		document.documentElement.lang = $language;
	});

	let { children } = $props();
</script>

<ModeWatcher />
<div class="flex h-screen w-screen flex-col overflow-x-hidden">
	<NavBar />
	<div class="mt-[50px] flex flex-1 flex-col">{@render children()}</div>
</div>
<!-- small 3D figure at the edge of every page except home (wide screens only) -->
<Companion />
<Chat />
