import assert from "node:assert/strict";
import { relative } from "node:path";
import { bindImports, csvLine, sha256 } from "./catalog.mjs";

// A partial finding stays partial by default. Supersede only a reviewed
// declaration with its exact prior evidence, after the named lane has passed.
const promotions = new Map([
  // Require both the npm command and discovery alongside a blocked PowerShell script.
  ["0bca561c95f2d180", ["plugin", "006a340f3670379203509b903a0009816f22c41ec262b31315a388074b4bcf4a"]],
  // Require the desktop ACP process, journal, restored preview and attachment cleanup.
  ["dbef1a5c84dad551", ["recovery", "01fb9c473d84de52c3c0fd29777fbae471adea8453905b817b58fe391b3d16e4"]],
  // Follow the active Claude transcript branch using its message and block identity.
  ["cc4959b30ff86177", ["plugin", "730bfca4d88f6e733d7022fdeef88b2be55b1685e4e7e6da8d11c9ea852315b0"]],
  ["37087aaacaf2c925", ["plugin", "9c570a4c1aa1cead7da3b1974da6c3f35aac4abffbf3697b192dee2eea779657"]],
  // Combine CLI callback routing and the conversation activity provider's approval precedence.
  ["995c19c3d1cec489", ["plugin", "fe0789c272e4f559b5e31de70a7e6702a738950e78ff50c48a1177df1d2fd4b2"]],
  // Confirm owned command cleanup separately from the private server and pipe lifecycle.
  ["f3918152146d0d5e", ["plugin", "119d73d9c759212abc0a4faed9b43692c8a81c8a1ed1199e0064e78eca5e6514"]],
  ["0f377f9b679746ba", ["plugin", "05a12b73278a2783d3ba7aa5eed3e82c71f89617540000e3cc30c94569578490"]],
  // Retain the original command identity across transient activation writes and lost replies.
  ["e272c3175c64ba4a", ["plugin", "82ed3d7b3d68f27dca121d162e5b33b16dd7d185f6c2825d6b4680a0e99ed9c1"]],
  // Check ownership across active and retried continuation records in two store handles.
  ["10d41ab00f6a0a7d", ["plugin", "54735f2150c1fa89d592a00a738508e333b779fda38e3c9c3e241a01a44199bb"]],
  // A live start reservation, matching operation and committed receipt are now checked across the execution and CLI providers.
  ["747c142fd138f68c", ["plugin", "f99aab5d16aae64855b6d1244adcad450085e94ea3e8add2a83aebac93a2b0d3"]],
  ["d878f30334bc95c5", ["plugin", "cecbd10d90741c9da3debf174d2999b327bee42eb10fa624d508447a43417153"]],
  // Read argv from fresh child programs using the initial prompt API through issued and redeemed launch tickets.
  ["a31b19d651c43132", ["plugin", "753cb4f1af7a1bc56dfad86cad6ccd2241301ac92ca0b622a001d001ed50967f"]],
  ["731604c845b456c5", ["plugin", "7edbeae3e0e826650297c99a50091bfe5682c3416d3b13ef773875ce8c4a4306"]],
  ["9ce9e85ff2251cf1", ["plugin", "be0f2c49d2ab0ce09d45c16996db5a96ec4cbe6cb3355b275cae9722b57c49b8"]],
  ["309f404bf50cea0b", ["plugin", "a8a845d6dc0c7bac38123ec08cfc929034948004fc724bd5a6c285b91712f95a"]],
  ["d0b1c381edfa28e1", ["plugin", "5a187467f1633f1fe63fe2bbcdc4e370db922da1fac3e97f6a88bc4f8251f5e9"]],
  // Verify typed account decisions and the menu and reason in one persisted response.
  ["3864cbc62f790cf3", ["plugin", "f1ab247ae4c08352ab836a5bced20caba7c06897cf3cfef5b626d9ede16a3203"]],
  ["64787ff798cae323", ["plugin", "ef7970e2032be463bb8dbcb9582e5e8565810cadb7f507420d7e3c4dea64f676"]],
  // Reopen native recordings through the conversation store and verify their UI projections.
  ["4b9a4ce48cf3f7aa", ["plugin", "6bb2a4d6f06d1c431d71914249a04b86b6570b4e44c7b730382aeedeb7bc1742"]],
  ["a4a7b79added5885", ["plugin", "24194682ca1982b65097956d5d4eaae2c902040aaf56e81d238c6811e403cb23"]],
  ["b77167fbf96022d7", ["plugin", "fff3965466abec548b01844151387180fa97683ee14a998e798f130abaaa66b3"]],
  ["4f6c32713bf1f35f", ["plugin", "37929649e80193203a2fcfdc3d17b567c5e9ab02c07f085b65ca23d18907584f"]],
  ["a71905d3efcfee69", ["plugin", "e3286a18f2b45ed544f27f2d87b8c7f21331d1c28e52c0206f9c6804267e7816"]],
  ["1bce0ebcd6cefaf9", ["plugin", "39ca7073be08a976cfbe86f58da2656a597f98cc9db4a7560bd5626b9de69c92"]],
  // Check native handover and queued input across the workflow, scheduler and Pi.
  ["4b150016f0c3467d", ["plugin", "fd4f431b5446f9ac296ce147355d1f604eabbf35d4e6f6e2d882a567e29de9e6"]],
  ["53c47c4cc662f54b", ["plugin", "7c6244f293895cff3485369a09acb1df91deb7f3bb0dbe66dfb4a5b48038ce21"]],
  ["5119d70d2c53184c", ["plugin", "ac16d15c48f95292d94f0579a994fb995f2b4571bf1a328b8a8d2a18258c767a"]],
  // Guard history adoption, preserve startup refusals and check the lifetime of outstanding actions.
  ["40a1dce87e1825cb", ["plugin", "7feb44716bdfbb457c0b45ceefeeafbb8b80a294d693733351b18cfa0181c39a"]],
  ["54c7c4aff4ff702a", ["plugin", "dd12bc6d6e989ecd05538aa94bf20eca1b305b0da7102d1c0068c137d0319464"]],
  ["a208fe6fed644631", ["plugin", "62bbd515d6d17be8cd20412056f317c8444ddbff2d333a55f7e8adb971d88ab9"]],
  ["9c90886d8f2eee77", ["plugin", "74f1940acf1b808adf0fc5c1805e4ac78c58eedb672f49b1af45318ca692fbd0"]],
  ["4d005cea74a1d4b5", ["plugin", "24e6f2a4fc53dd15ee5b86519c3d872679df83f88d21b65a2309270999c7cfd9"]],
  // Exercise live option acknowledgements, provider notices, linked files and Droid task ownership.
  ["23b5ad4a13e8509a", ["plugin", "041545345e443fd247155179d4794eded4727bb2f9384d96221afde2d975dc94"]],
  ["e3082290c722ff98", ["plugin", "eb94e1d4cc8823543a0f12f8e0cbf76c7824fb27439e9421f45bd332290fd05c"]],
  ["5889d995d3ae120b", ["plugin", "c68c9052554af2ad8dc1f9ea6d7c9ed0ee47b829a6e2b2f36e78cfdbca6db402"]],
  ["97490d08fe331a66", ["plugin", "33f93f5607915f5067a3355378a8bf736a13bb1425b44d0a3b3dbb621d866f43"]],
  ["27de5249e34dc36d", ["plugin", "1b1aec2f4528b4d58852e7d6975e8963c53fe281d0e29c11e0c747d28fa8ac20"]],
  ["8759016f09fcfc9b", ["plugin", "7f6bea77ba2587077682a089ea63ddeb6088895fc5a2aa70dbf3ef8d0092ae8e"]],
  // The desktop checks unknown bubbles, Esc after dispatch, and immediate or late refusals.
  ["537c10105b53734e", ["delivery", "fea124392e3b4a9fbf97ab102c45a42f1d5f609c63be790332413e17769884a5"]],
  ["7bb1b296ff2590ae", ["delivery", "d0d1d6d1ebf1566bc7fd19bdd821eeb34dd4010bb07a2f6be023f03e37cafb72"]],
  ["3b2eb956f4c48468", ["delivery", "38a5966bec512644504cf7434e5f52494764f16c13508f23938c6347f6458605"]],
  // Exercise private Codex pipes through stop, delayed replies, backpressure and reconnection.
  ["b0870d6b8e8004fd", ["plugin", "6e7c0461caba5e81121175fe9e877e1a839b4f7af644bf4cc6fa08af72e6c3a8"]],
  ["402c8bfac9d35ca1", ["plugin", "180d4bc473e17ef9b72e249ea09b059f11f5e40c18288b6dfad3f3808392f500"]],
  ["1f6629a125f3e35e", ["plugin", "57cf55f86042e2953499bdc8ff468ffb4479fbeb985a79bc56be56892a220113"]],
  ["ff0cfbdd384d07d2", ["plugin", "ee9b309f42f6a55914f9449747689695a8d19485016243dc5cb53c3a02e0e6da"]],
  ["2f9ee4c56e22dc12", ["plugin", "c0e9183d13a65a3ebffb286d081842ffa4af1c47bc49de79c2417399d4e87187"]],
  ["1617ae08b9ef4dec", ["plugin", "1fea2aa9d1b9f4dd4ec7bc1f8bf77e39dcd93cf5f7f02a29410ffbb1c6fe3b70"]],
  ["e7541133f615a355", ["plugin", "0e0ff231da8ead0f8cfa6202c5a7f46844601a2122599cfae0b3993c514d6b54"]],
  ["23a985cb702d5e79", ["plugin", "aa92e01bb142ea7c55bc50d23481550353852853ff504628a5cc1266bf5ac751"]],
  ["105ac7ddc0d15ece", ["plugin", "26f4a10ef3c23992fe619bc717e681375425d5c101386dcef35309a19f1cc429"]],
  ["58a78d48cceb3c24", ["plugin", "e89a1c349229d81241da75ad6cf72534e0ed493372ba40baf5576d5aee775805"]],
  ["d617d83cfb5f8130", ["plugin", "6e1212e6ee0b89094fe5aee00bdecfb36849ca3530489c2fe4a3ae484b402b29"]],
  ["17c83c39219c34b0", ["plugin", "796ea7c301b0ed2c4d2e1fa936bb7725ddf322b6feb2157d34007503d46320d6"]],
  ["7d866c9c1586b85a", ["plugin", "7d682d1a473ef298ff3cacadecd3b3631e0eafbe9fcf1e6b47e618f8c562237b"]],
  ["6c835ec952793644", ["plugin", "57b377d4aeeed3d6c70f10d0418156626afd68fcb0dfbf5f71e37c0d4a88852d"]],
  ["99b2fa4acc9ed8c4", ["plugin", "8e9292780a1c2351e179ff65c90569a41d84b8d6307ce4573b45b005b4526dc5"]],
  ["b60053e9268a4059", ["plugin", "a0265ccb0924023d12c0b76669db5659593d9684800c83c0b92ef110c9949554"]],
  // Check native adoption, process ownership and recovery across independent readers.
  ["123f902765bccc3a", ["plugin", "41f03ca3170039befd2e53a3a175993d489d39e8cc54ec6ad2f69ec8f809b989"]],
  ["d322b1e98236d5e4", ["plugin", "f402ec5108aad613cd04ebe08bfb0fe3a9dfbd67c0e63d08e5e9c30e5001bd0b"]],
  ["132fd8937ce9739d", ["plugin", "7a6e47e2d38b4eaa2631c46eb32a900601621750f897d4660cc7435b421f9f68"]],
  ["32e00effa39aa8fd", ["plugin", "e4e73d040c244704b51e2c78dc4b701af9ec97f6b9c1418965fdc3ff171eceb9"]],
  ["8351ef4aef9bb5bf", ["plugin", "595c17463b93e5139079415971cba45102d391ab8419c2aa7fa7eef3ea4f264c"]],
  ["4c10919fb38edbbb", ["plugin", "8368f0dd26892194178e49a8a2902a29fd74c1846cecf6f9506f3e18e95a9de5"]],
  ["3af700da5c368ef4", ["plugin", "9dc95c89246f3e68847723d934fe01933209102ed7878561e4293a830bc28206"]],
  ["0237047d7bd2fc48", ["plugin", "31d6acde55dae72182cb55fc0a85b839ba0e65338fb3aac55e272856c8762c7e"]],
  // Verify settled history snapshots and native fork dependencies across actual deletes.
  ["ad7746c3d71bbdac", ["plugin", "b5261ca6983f163d9095b7b99934c9672a7313148b39004b222c8ac745d09696"]],
  ["9bdbc7ee27200237", ["plugin", "a1da3e4e30f709f2da84e8e990477c9a9a48d85e4dad2cb702abed3f2acb9eca"]],
  ["054ea12b3799722b", ["plugin", "849aee3c4d8e10e88895c68c5121728dc60dae293fdd23fb9bfde3dd85a04f77"]],
  ["bd7383190cd9db21", ["plugin", "5178ac7540ad425989aa226974b8cdd5f556c4abc0755dc3e7386cc003802064"]],
  ["76382048eb65fd85", ["plugin", "81a4f39267d0cdd7cf24e4df523a74988b83c2dcd0feadcb02d9d9bf04912c38"]],
  ["c4d4fe17ad421898", ["plugin", "a1f4b8ce9e5b80a0a52b4a442befc044d1798f4d220dc19079431e8899d6ef15"]],
  ["7671df0174ba4827", ["plugin", "c45d0406f976151840a2506327c236f4cda3338d88dbf85c28319c50e90e9aa4"]],
  // Codex rollouts, native questions and approvals, and live child activity at each transition.
  ["71825274ecde0947", ["plugin", "2ca2ed0cd1865ac11d104cf86d53639f1495ffd675314067962b34db6c9f1e70"]],
  ["ec741cb5dd59acea", ["plugin", "1c2b3bf6f1f2a2bc86d8352b47d28a143cb0d26e7683c3c2c6213d9e5526c127"]],
  ["63bd50a4411dae21", ["plugin", "33bdd140db1ee4b4c00ed6135ac70504f69f749ab48f46b24315551da6ad3bc5"]],
  ["2fb777f9441e0ab5", ["plugin", "239a36cc0628d38fd5159c49ab67fc81d0c87734646e271dc9953b87ea142dfb"]],
  ["9a76a9e8f6393e78", ["plugin", "a78a2c1858680acbd88f121a5bd0a0a28bc7e32e3b914d53946fb1a99b936952"]],
  ["eee0eb304ec44946", ["plugin", "ce48bd6490301178615fdeca72f6dd0d2e8fd35876672983ec130d535c9a37e5"]],
  ["108a7e27273f6c48", ["plugin", "60a0042f9b9ef07dc7e83d888dba922420e2384fb1a9f8ed81301be7b13b8ffb"]],
  ["f7bd61d846e1b06d", ["plugin", "68010240c4cc17110a18ad7eb4e864dbd9983db2653c17ced974775a23091c32"]],
  ["2b8dd28e27c5665e", ["plugin", "47c505f2bc11fcf8262da7b667182d3d05160d3dd25bdcc9ce3c3f787e5407a3"]],
  ["607c9bc97dd85d6f", ["plugin", "bbb740a501c10a2b9a2018240191c6094247593ab612a2dfe049a7cbb1248c89"]],
  ["585d47dbff8433be", ["plugin", "0fa7ff272d09164d53bccf93b8edbdde2a4b44156cb617cef2d1a3ac60ff8155"]],
  ["3da5e345901d2392", ["plugin", "4242825de3e12986d97a014a4a110d52e26caddc57ef289524b79185fb7d2d77"]],
  ["4fd3f66524bca52b", ["plugin", "6880aba54161df21bdbd393cb179acd4b24ab92aba4075454640930808ea843a"]],
  ["f74791e53987fc28", ["plugin", "38088714144a03f5bbe28cfda112567c89d9b79a94156e8af131621ef6be05ec"]],
  ["0c8266bf70834e63", ["plugin", "cea9eef36f833c28129ed6fd97352193d382e476d6900f335c22b5c635faf6e3"]],
  // The Windows PTY now exercises PowerShell scripts, functions, and cmd wrappers.
  ["a8d2238f7ff7edc7", ["plugin", "1a406d643a244a6af8c75a0068d4e157057a3671e7ca7e265033ed734113c27c"]],
  // The desktop now exercises the double click and subsequent send on the same session.
  ["501ceaf9ffe74c03", ["delivery", "18f4645a1c9dd7f68816d0330ecd86609dcef2b602492f6333658dd97b885660"]],
  // Stop while the draft's preparatory read is pending, then release the read.
  ["569ff7127e07f824", ["delivery", "66aba6641aea4f009799f3b707495961d3128d2fb3b6e00aa5a9385dbbbbe20f"]],
  // Missing Codex rollout releases its native thread for another conversation.
  ["0c60e9d440aa7b7e", ["plugin", "cf67666bfd961be7a052897954dd9a60dc25c0ad0b34aa743de69273fcff9082"]],
// Explicit Codex refresh joins or replaces a pending program lookup.
  ["60ed780a8c2f1ce9", ["plugin", "0ef3526bc92441d3eb23c34bb4e512577c329a2dceb8ed74881f76d212fd5a6c"]],
  ["121048ac387d83ad", ["plugin", "e4a15f45bdb0103af7c854c309628357425b13e431cd00155abc1ed7ee01aaad"]],
  ["249481418f20f161", ["plugin", "1ff2c142e5370f7a34dc0a82e18f8ec700b102c65020b9db0f17eee6ee798e2c"]],
  ["e1808f2ce764db26", ["plugin", "1e39b14105f779da923a98de2d3bd5fe8cfec7000d9d1493d97defdf4bea2ce7"]],

  // Transport behavior, including a dedicated app-server session deadline.
  ["c31c66566b58e0e4", ["plugin", "877265e9207d072d79f560660f98afe656c9aebc141cf4f97899214eb98d1476"]],
  ["a3bf317d8f00d37b", ["plugin", "dcedfe9e66fa8829fdc4e641d4e81871ac03be79de8360fd763fada11cbf76f8"]],
  // OpenCode SQLite pages, omissions and per-session activity.
  ["5b5ada9e0e2a7b2e", ["protocol", "5e57eb0a5be937336957da39c3bb4e76e48659614cdf4308729dfa425d421bdd"]],
  ["fad9b3cc2b98ef55", ["protocol", "905ece9be28492eff1302da03f2879b2706ecb157030e67b50872f3db8eedf00"]],
  ["c5af54381f00f18c", ["protocol", "995e896abafd135fd892260054e0987401da1cc0b9cd37b9bb84216c94c7da57"]],
  ["6515b815a373a450", ["protocol", "4cfc6c32c9bf5ce3116a4038f40023738aaff808e39603169220ef4372d16d75"]],
  ["e2f31a28f6095ce6", ["protocol", "565c0eb80ef6431d5fec38be63712555169a6396de0f58da919cd05d739c4fd2"]],
]);

function approvedUpgrade(row, evidence) {
  if (row.status !== "部分验证" || row.unmatched || !row.fields || evidence?.status !== "passed") return false;
  const approval = promotions.get(row.id);
  return approval && approval[0] === evidence.source && approval[1] === sha256(JSON.stringify(row.fields));
}

// These adapters only translate the test's I/O and result shape. Point
// reviewers to the product implementation as well as the recorded binding.
const productAdapters = new Map([
  ["plugins/model-cli/src/protocols/codex-reported-policy.ts", ["plugins/model-cli/src/protocols/codex-reported-policy.ts",
    "只核对原生回执的策略识别，诊断与执行分开。Yomni 的工作区写入和审批配置保持原值"]],
  ["plugins/model-cli/tests/orca-transcript-regions.mjs", ["plugins/model-cli/src/transcript-regions.ts",
    "同步原测通过文件读取适配器驱动同一分块算法，异步用例直接调用产品读取器"]],
  ["plugins/model-cli/tests/orca-opencode-pages.mjs", ["plugins/model-cli/src/opencode-transcript.ts",
    "验证 SQLite 分页、会话信号和独立省略记录，界面仅沿用现有历史不完整状态"]],
]);

const implementations = new Map([
  ["exec-file-capture-bytes", "packages/plugin-sdk/src/workspace-process.ts"],
  ["saved-clone-target", "plugins/projects/src/project-clones.ts"],
  ["worktree-diff-stamp", "plugins/git/src/run-changes.ts"],
  ["created-worktree-path-identity", "plugins/worktrees/src/worktrees.ts"],
  ["worktree-symlink-detection", "plugins/worktrees/src/worktrees.ts"],
  ["git-dir-branch-state", "plugins/worktrees/src/worktrees.ts"],
  ["worktree-removal-real-git", "plugins/worktrees/src/worktrees.ts"],
  ["worktree-logic", "plugins/worktrees/src/worktrees.ts"],
  ["worktree-removal-safety", "plugins/worktrees/src/worktrees.ts"],
  ["terminal-bracketed-paste", "plugins/terminal/ui/terminal-paste.ts"],
  ["edge-wrapped-terminal-http-links", "plugins/terminal/ui/terminal-links.ts"],
  ["cross-platform-path", "plugins/worktrees/src/git-paths.ts"],
  ["git-remote-error", "plugins/project-actions/src/git.ts"],
  ["git-status-porcelain-parser", "plugins/file-manager/src/git-status.ts"],
]);

// Vitest expands one declaration into several result names. Pin both the
// reviewed inputs and the implementation so a partial table never earns credit.
const parameterized = new Map([
  ["983396d430bb9590", {
    file: "src/main/codex/structured/threads/codex-reported-permission-mode.test.ts",
    hash: "6c29ed4a457a91edca7eed9bf067b25cbee4a77e6e37cf13ca598da2b50fdafa",
    binding: "plugins/model-cli/src/protocols/codex-reported-policy.ts",
    values: ["'workspace-write'", "{ type: 'workspaceWrite', writableRoots: [ '/configured' ] }"],
  }],
]);

function verifiedExpansion(row, suite, binding, name, counts) {
  const expansion = parameterized.get(row.id);
  if (row.flags !== "each" || !expansion || expansion.file !== suite.file ||
      expansion.hash !== suite.hash || binding !== expansion.binding || !name.endsWith("%o")) return false;
  return expansion.values.every(value => counts.get(name.slice(0, -2) + value) === 1);
}

export function protocolEvidence(catalog, report, repoRoot) {
  const evidence = new Map();
  if (!report) return evidence;
  assert(report.matched && report.matched === report.cases.length, "Incomplete protocol run");
  const counts = new Map();
  for (const name of report.cases) counts.set(name, (counts.get(name) ?? 0) + 1);
  const byPath = new Map(catalog.suites.map(s => [s.file, s]));
  for (const input of report.inputs) {
    const suite = byPath.get(input.test);
    assert(suite?.hash === input.sha256, "Test changed: " + input.test);
    const target = report.bindings.find(b => b.test === input.test)?.targets[0];
    assert(target, "Missing target: " + input.test);
    const binding = relative(repoRoot, target).replaceAll("\\", "/");
    assert(binding.startsWith("plugins/model-cli/"), "Unexpected binding: " + target);
    const [implementation, boundary] = productAdapters.get(binding) ?? [binding];
    const key = row => input.test + "::" + [row.group.replaceAll(" > ", " "), row.title].filter(Boolean).join(" ");
    const byName = Map.groupBy(suite.cases, key);
    for (const row of suite.cases) {
      // Dynamic titles, conditional cases and repeated names need their own
      // expansion evidence. Never credit the containing file indiscriminately.
      const name = key(row);
      if (row.unmatched || byName.get(name).length !== 1) continue;
      if (row.flags ? !verifiedExpansion(row, suite, binding, name, counts) : counts.get(name) !== 1) continue;
      const note = row.flags ? "相同原测在两端通过，已逐项核对参数展开、源码摘要和目标绑定"
        : "同版本原测两端通过，已核对导入路径及完整测试名";
      evidence.set(row.id, { status: "passed", implementation, source: "protocol",
        note: note + (boundary ? "。" + boundary : "") });
    }
  }
  return evidence;
}

const counts = items => Object.fromEntries([...Map.groupBy(items, value => value)].map(([k, v]) => [k, v.length]));
export function buildReport(catalog, candidates, targets, functional, protocol, plugin = new Map()) {
  const proposals = new Map();
  const queues = catalog.suites.map(suite => {
    const exact = bindImports(suite.imports, targets);
    // A generic function such as runProcess can have exactly one unrelated
    // export. Require independent retrieval evidence before proposing a file.
    const bindings = exact && Object.values(exact).every(path => suite.cases.some(row =>
      candidates.get(row.id)?.some(hit => hit.path === path))) ? exact : undefined;
    const entries = suite.cases.map(row => {
      const hits = candidates.get(row.id) ?? [];
      const local = plugin.get(row.id);
      const result = approvedUpgrade(row, local) ? local : functional.get(row.id) ?? local;
      const direct = protocol.get(row.id);
      const evidence = [functional.get(row.id), local, direct].filter(Boolean);
      const failed = evidence.some(item => item.status === "failed");
      const reviewed = row.status !== "待核验";
      const implementation = direct?.implementation ?? result?.implementation ??
        implementations.get(row.file.split("/").at(-1).replace(/\.test\.ts$/, ""));
      const primary = direct ?? result;
      const upgrade = approvedUpgrade(row, primary);
      if ((!reviewed || upgrade) && !failed && !row.unmatched && implementation && evidence.length) {
        const status = direct ? "原断言通过" : result.status === "passed" ? "行为用例通过" : "部分验证";
        const note = (upgrade ? "原记录「" + row.note + "」。补验结果：" : "") + primary.note;
        proposals.set(row.id, { status, implementation, note, ...(upgrade && { upgrade: primary.source }) });
      }
      const decision = failed ? "本批失败" : row.unmatched ? "源码待复核" :
        proposals.get(row.id)?.status ?? (reviewed ? row.status : evidence.length ? "执行结果待复核" :
          suite.native ? "原生入口待核验" : bindings ? "同名导出待双跑" :
          hits.length ? "候选实现待核验" : "未找到可靠候选");
      return { id: row.id, module: row.module, file: row.file, line: row.line, group: row.group, title: row.title,
        hash: row.hash, flags: row.flags, symbols: row.symbols, previous: row.status, decision, evidence,
        implementation: proposals.get(row.id)?.implementation ?? row.implementation, note: row.note, candidates: hits };
    });
    const unresolved = entries.filter(e => e.previous === "待核验" && !proposals.has(e.id));
    return { file: suite.file, module: entries[0].module, bindings, exact, native: suite.native,
      count: entries.length, remaining: unresolved.length,
      withCandidate: unresolved.filter(e => e.candidates.length).length, entries };
  });
  const rows = queues.flatMap(q => q.entries);
  const summarize = list => ({
    total: list.length, prior: list.filter(r => r.previous !== "待核验").length,
    added: list.filter(r => proposals.has(r.id) && r.previous === "待核验").length,
    upgraded: list.filter(r => proposals.get(r.id)?.upgrade).length, decisions: counts(list.map(r => r.decision)),
  });
  const modules = Object.fromEntries([...Map.groupBy(rows, r => r.module)].map(([k, list]) => [k, summarize(list)]));
  const summary = { ...summarize(rows), modules, newEvidence: counts([...proposals.values()].map(p => p.status)),
    files: queues.length, exactExportFiles: queues.filter(q => q.exact).length,
    suggestedFiles: queues.filter(q => q.bindings).length,
    sourceMismatch: rows.filter(r => r.decision === "源码待复核").length,
    withCandidates: rows.filter(r => r.candidates.length).length };
  const backlog = queues.filter(q => q.remaining).sort((a,b) => Number(!!b.bindings) - Number(!!a.bindings) ||
    b.withCandidate - a.withCandidate || b.remaining - a.remaining || a.file.localeCompare(b.file));
  return { rows, summary, proposals, backlog };
}

export function updatedCsv(catalog, proposals) {
  const lines = catalog.source.split(/\r?\n/);
  for (const [i, row] of catalog.rows.entries()) {
    const change = proposals.get(row.id);
    if (!change) continue;
    const fields = row.fields.slice();
    if (change.upgrade) {
      assert(approvedUpgrade(row, { source: change.upgrade, status: "passed" }));
      assert.equal(change.status, change.upgrade === "protocol" ? "原断言通过" : "行为用例通过");
      assert(change.note.includes(row.note));
    } else {
      assert.equal(row.status, "待核验");
      assert(!fields[9] && !fields[10] && !row.unmatched);
    }
    fields[1] = change.status;
    fields[9] = change.implementation;
    fields[10] = change.note;
    lines[i + 1] = csvLine(fields);
  }
  return lines.join(catalog.source.includes("\r\n") ? "\r\n" : "\n");
}
