/**
 * Admin UI for Shopify Shipping Rules.
 *
 * Builds a nested condition tree (AND/OR groups and leaves for product price,
 * product tag, vendor, and zip code) and saves rules to the worker's admin API.
 */
(() => {
	const $ = (id) => document.getElementById(id);

	const state = {
		shop: new URLSearchParams(location.search).get("shop") || "",
		token: localStorage.getItem("admin_token") || "",
		rules: [],
		editing: null, // Rule being edited.
	};

	if (state.shop) $("shop-input").value = state.shop;
	if (state.token) $("token-input").value = state.token;
	updateInstallLink();

	$("connect-btn").addEventListener("click", () => {
		state.shop = $("shop-input").value.trim();
		state.token = $("token-input").value.trim();
		localStorage.setItem("admin_token", state.token);
		updateInstallLink();
		loadRules();
	});
	$("new-rule-btn").addEventListener("click", () => openEditor(newRule()));
	$("reload-btn").addEventListener("click", loadRules);
	$("save-btn").addEventListener("click", saveRule);
	$("cancel-btn").addEventListener("click", closeEditor);
	$("delete-btn").addEventListener("click", deleteCurrent);

	["rule-name", "rule-priority", "rule-enabled", "action-type", "action-name",
		"action-price", "action-currency", "action-min", "action-max"].forEach((id) => {
		$(id).addEventListener("input", renderPreview);
	});

	function updateInstallLink() {
		const shop = state.shop;
		const link = $("install-link");
		if (shop) {
			link.href = `/api/shopify/install?shop=${encodeURIComponent(shop)}`;
			link.style.display = "inline";
		} else {
			link.style.display = "none";
		}
	}

	async function api(path, opts = {}) {
		const headers = Object.assign(
			{ "content-type": "application/json" },
			opts.headers || {},
		);
		if (state.token) headers["authorization"] = `Bearer ${state.token}`;
		const sep = path.includes("?") ? "&" : "?";
		const url =
			path.startsWith("/api/rules") && state.shop
				? `${path}${sep}shop=${encodeURIComponent(state.shop)}`
				: path;
		const res = await fetch(url, { ...opts, headers });
		if (!res.ok && res.status !== 204) {
			const text = await res.text();
			throw new Error(`${res.status}: ${text}`);
		}
		if (res.status === 204) return null;
		return res.json();
	}

	async function loadRules() {
		if (!state.shop) {
			toast("Enter a shop domain first");
			return;
		}
		try {
			state.rules = (await api("/api/rules")) || [];
			renderRules();
		} catch (err) {
			toast(err.message);
		}
	}

	function renderRules() {
		$("shop-label").textContent = state.shop
			? `Shop: ${state.shop}`
			: "No shop connected";
		$("rule-count").textContent = state.rules.length
			? ` · ${state.rules.length} rule(s)`
			: "";
		const list = $("rules-list");
		list.innerHTML = "";
		$("empty-state").style.display = state.rules.length ? "none" : "block";
		for (const rule of [...state.rules].sort(
			(a, b) => a.priority - b.priority,
		)) {
			const li = document.createElement("li");
			li.innerHTML = `
				<span class="badge ${rule.enabled ? "on" : "off"}">
					${rule.enabled ? "on" : "off"}
				</span>
				<strong style="flex:1">${escapeHtml(rule.name)}</strong>
				<span class="hint">priority ${rule.priority}</span>
				<span class="hint">${rule.action.type}</span>
			`;
			const edit = document.createElement("button");
			edit.textContent = "Edit";
			edit.addEventListener("click", () => openEditor(structuredClone(rule)));
			li.appendChild(edit);
			list.appendChild(li);
		}
	}

	function newRule() {
		return {
			id: crypto.randomUUID(),
			name: "New rule",
			enabled: true,
			priority: 100,
			condition: { type: "group", logic: "AND", children: [] },
			action: {
				type: "add_rate",
				service_name: "Standard",
				price_cents: 995,
				currency: "USD",
			},
			_isNew: true,
		};
	}

	function openEditor(rule) {
		state.editing = rule;
		$("editor-card").style.display = "block";
		$("editor-title").textContent = rule._isNew ? "New rule" : "Edit rule";
		$("rule-name").value = rule.name;
		$("rule-priority").value = rule.priority;
		$("rule-enabled").value = rule.enabled ? "true" : "false";
		$("action-type").value = rule.action.type;
		$("action-name").value = rule.action.service_name || "";
		$("action-price").value = rule.action.price_cents ?? "";
		$("action-currency").value = rule.action.currency || "";
		$("action-min").value = rule.action.min_delivery_days ?? "";
		$("action-max").value = rule.action.max_delivery_days ?? "";
		$("delete-btn").style.display = rule._isNew ? "none" : "inline-block";
		renderCondition();
	}

	function closeEditor() {
		state.editing = null;
		$("editor-card").style.display = "none";
	}

	async function saveRule() {
		if (!state.editing) return;
		const body = collectRule();
		try {
			const isNew = state.editing._isNew;
			const url = isNew ? "/api/rules" : `/api/rules/${body.id}`;
			await api(url, {
				method: isNew ? "POST" : "PUT",
				body: JSON.stringify(body),
			});
			toast("Saved");
			closeEditor();
			await loadRules();
		} catch (err) {
			toast(err.message);
		}
	}

	async function deleteCurrent() {
		if (!state.editing || state.editing._isNew) return;
		if (!confirm("Delete this rule?")) return;
		try {
			await api(`/api/rules/${state.editing.id}`, { method: "DELETE" });
			toast("Deleted");
			closeEditor();
			await loadRules();
		} catch (err) {
			toast(err.message);
		}
	}

	function collectRule() {
		const r = state.editing;
		return {
			id: r.id,
			name: $("rule-name").value,
			enabled: $("rule-enabled").value === "true",
			priority: Number($("rule-priority").value) || 100,
			condition: r.condition,
			action: {
				type: $("action-type").value,
				service_name: $("action-name").value || undefined,
				price_cents: numOrUndef($("action-price").value),
				currency: $("action-currency").value || undefined,
				min_delivery_days: numOrUndef($("action-min").value),
				max_delivery_days: numOrUndef($("action-max").value),
			},
		};
	}

	function numOrUndef(v) {
		if (v === "" || v == null) return undefined;
		const n = Number(v);
		return Number.isFinite(n) ? n : undefined;
	}

	/* -------- Condition tree rendering -------- */

	function renderCondition() {
		const root = $("condition-root");
		root.innerHTML = "";
		root.appendChild(renderNode(state.editing.condition, null));
		renderPreview();
	}

	function renderNode(node, parent) {
		if (node.type === "group") return renderGroup(node, parent);
		return renderLeaf(node, parent);
	}

	function renderGroup(group, parent) {
		const wrap = document.createElement("div");
		wrap.className = `group ${group.logic === "OR" ? "or" : "and"}`;
		const header = document.createElement("div");
		header.className = "group-header";

		const sel = document.createElement("select");
		for (const op of ["AND", "OR"]) {
			const o = document.createElement("option");
			o.value = op;
			o.textContent = op;
			if (op === group.logic) o.selected = true;
			sel.appendChild(o);
		}
		sel.addEventListener("change", () => {
			group.logic = sel.value;
			wrap.className = `group ${group.logic === "OR" ? "or" : "and"}`;
			renderPreview();
		});

		header.appendChild(document.createTextNode("Match "));
		header.appendChild(sel);
		header.appendChild(document.createTextNode(" of:"));

		if (parent) {
			const rm = mkBtn("Remove", () => {
				removeChild(parent, group);
				renderCondition();
			});
			rm.classList.add("danger");
			header.appendChild(rm);
		}
		wrap.appendChild(header);

		for (const child of group.children) {
			wrap.appendChild(renderNode(child, group));
		}

		const adders = document.createElement("div");
		adders.className = "row";
		adders.appendChild(
			mkBtn("+ price", () => addLeaf(group, "product_price")),
		);
		adders.appendChild(mkBtn("+ tag", () => addLeaf(group, "product_tag")));
		adders.appendChild(
			mkBtn("+ vendor", () => addLeaf(group, "product_vendor")),
		);
		adders.appendChild(mkBtn("+ zip", () => addLeaf(group, "zip_code")));
		adders.appendChild(
			mkBtn("+ group", () => {
				group.children.push({ type: "group", logic: "AND", children: [] });
				renderCondition();
			}),
		);
		adders.querySelectorAll("button").forEach((b) => b.classList.add("ghost"));
		wrap.appendChild(adders);

		return wrap;
	}

	function addLeaf(group, type) {
		group.children.push(defaultLeaf(type));
		renderCondition();
	}

	function defaultLeaf(type) {
		switch (type) {
			case "product_price":
				return {
					type,
					scope: "cart_total",
					operator: "greater_or_equal",
					value: 10000,
				};
			case "product_tag":
				return { type, scope: "any_item", operator: "equals", value: "sale" };
			case "product_vendor":
				return { type, scope: "any_item", operator: "equals", value: "" };
			case "zip_code":
				return { type, operator: "starts_with", value: "9" };
		}
	}

	function renderLeaf(node, parent) {
		const wrap = document.createElement("div");
		wrap.className = "leaf";

		const typeLabel = document.createElement("strong");
		typeLabel.textContent = labelFor(node.type);
		wrap.appendChild(typeLabel);

		if (node.type !== "zip_code") {
			const scopes =
				node.type === "product_price"
					? ["any_item", "all_items", "cart_total"]
					: ["any_item", "all_items"];
			wrap.appendChild(mkSelect(scopes, node.scope, (v) => (node.scope = v)));
		}

		const ops =
			node.type === "product_price"
				? [
						"equals",
						"not_equals",
						"greater_than",
						"greater_or_equal",
						"less_than",
						"less_or_equal",
					]
				: [
						"equals",
						"not_equals",
						"contains",
						"not_contains",
						"starts_with",
						"ends_with",
						"in",
						"not_in",
						"matches",
					];
		wrap.appendChild(mkSelect(ops, node.operator, (v) => (node.operator = v)));

		const input = document.createElement("input");
		input.type = node.type === "product_price" ? "number" : "text";
		input.value = Array.isArray(node.value) ? node.value.join(",") : node.value;
		input.placeholder =
			node.type === "product_price"
				? "cents"
				: node.operator === "in" || node.operator === "not_in"
					? "comma,separated,list"
					: "value";
		input.addEventListener("input", () => {
			if (node.type === "product_price") {
				node.value = Number(input.value);
			} else if (node.operator === "in" || node.operator === "not_in") {
				node.value = input.value
					.split(",")
					.map((s) => s.trim())
					.filter(Boolean);
			} else {
				node.value = input.value;
			}
			renderPreview();
		});
		wrap.appendChild(input);

		const rm = mkBtn("×", () => {
			removeChild(parent, node);
			renderCondition();
		});
		rm.classList.add("danger");
		rm.title = "Remove";
		wrap.appendChild(rm);

		return wrap;
	}

	function labelFor(type) {
		return {
			product_price: "Product price",
			product_tag: "Product tag",
			product_vendor: "Vendor",
			zip_code: "Zip code",
		}[type];
	}

	function mkSelect(options, current, onChange) {
		const s = document.createElement("select");
		for (const opt of options) {
			const o = document.createElement("option");
			o.value = opt;
			o.textContent = opt.replace(/_/g, " ");
			if (opt === current) o.selected = true;
			s.appendChild(o);
		}
		s.addEventListener("change", () => {
			onChange(s.value);
			renderPreview();
		});
		return s;
	}

	function mkBtn(label, onClick) {
		const b = document.createElement("button");
		b.textContent = label;
		b.addEventListener("click", onClick);
		return b;
	}

	function removeChild(parent, node) {
		if (!parent) return;
		const idx = parent.children.indexOf(node);
		if (idx >= 0) parent.children.splice(idx, 1);
	}

	function renderPreview() {
		if (!state.editing) return;
		$("preview-json").textContent = JSON.stringify(collectRule(), null, 2);
	}

	function escapeHtml(s) {
		return String(s ?? "").replace(/[&<>"']/g, (c) => ({
			"&": "&amp;",
			"<": "&lt;",
			">": "&gt;",
			'"': "&quot;",
			"'": "&#39;",
		})[c]);
	}

	function toast(msg) {
		const el = $("toast");
		el.textContent = msg;
		el.classList.add("show");
		clearTimeout(toast._t);
		toast._t = setTimeout(() => el.classList.remove("show"), 2500);
	}

	if (state.shop && state.token) loadRules();
})();
