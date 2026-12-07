pub struct RiskyCommandDefinition {
    pub program: &'static str,
    pub argument_pattern: &'static str,
    pub reason: &'static str,
    pub check_arguments_only: bool,
}

pub const RISKY_COMMANDS: &[RiskyCommandDefinition] = &[
    RiskyCommandDefinition {
        program: "npx",
        argument_pattern: "*",
        reason: "Npx",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "dlx",
        argument_pattern: "*",
        reason: "Dlx",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "bunx",
        argument_pattern: "*",
        reason: "Bunx",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "exec",
        argument_pattern: "-c",
        reason: "Exec",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "x",
        argument_pattern: "-c",
        reason: "X",
        check_arguments_only: true,
    },
    // NOTE: `work_protection::classify_command` also enforces a strict
    // safe-flag allowlist (`--version`, `-v`, `-V`, `--help`, `-h`) for `node`
    // and `nodejs`, so running script files (`node tools/x.js`) is always
    // classified `Risky` (M-3).
    RiskyCommandDefinition {
        program: "node",
        argument_pattern:
            "-e|--eval|-pe|-p|--print|--eval=|--evaluate|--evaluate=|-e=|-p=|-pe=|--print=|--test",
        reason: "Node inline code / test execution",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "nodejs",
        argument_pattern:
            "-e|--eval|-pe|-p|--print|--eval=|--evaluate|--evaluate=|-e=|-p=|-pe=|--print=|--test",
        reason: "Node inline code / test execution",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "tsx",
        argument_pattern: "*",
        reason: "TypeScript runtime execution",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "ts-node",
        argument_pattern: "*",
        reason: "TypeScript runtime execution",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "cmake",
        argument_pattern: "-E|-P",
        reason: "CMake environment execution/script mode",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "deno",
        argument_pattern: "run|eval|task|test",
        reason: "Deno run/eval/task/test",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "php",
        argument_pattern: "-r",
        reason: "Php inline code",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "cargo",
        argument_pattern: "build|b|test|t|check|clippy|bench",
        reason: "Cargo build/b/test/t/check/clippy/bench",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "npm",
        argument_pattern:
            "install|i|ci|add|update|run|publish|exec|x|start|test|t|run-script|rebuild|restart|stop",
        reason: "Install/Update/Run/Publish/Exec/Rebuild/Restart/Stop",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "pnpm",
        argument_pattern: "install|i|ci|add|update|dlx|publish|run|exec",
        reason: "Install/Update/Dlx/Publish/Run/Exec",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "yarn",
        argument_pattern: "install|i|ci|add|update|dlx|publish|run|exec",
        reason: "Install/Update/Dlx/Publish/Run/Exec",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "bun",
        argument_pattern: "install|i|ci|add|update|x|dlx|publish|-e|test",
        reason: "Install/Update/X/Publish/Inline/Test",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "cargo",
        argument_pattern: "install|i|ci|add|update|publish|run|r",
        reason: "Install/Update/Publish/Run",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "go",
        argument_pattern: "install|i|ci|add|update|run|get|generate|test",
        reason: "Install/Update/Run/Get/Generate/Test",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "composer",
        argument_pattern: "install|i|ci|add|update|exec|run-script",
        reason: "Install/Update/Exec/RunScript",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "bundle",
        argument_pattern: "install|i|ci|add|update|exec",
        reason: "Install/Update/Exec",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "mvn",
        argument_pattern: "exec:exec|-Dexec.executable=|-Dexec.executable",
        reason: "Maven exec plugin",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "pip",
        argument_pattern: "install|i|ci|add|update",
        reason: "Install/Update",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "make",
        argument_pattern: "*",
        reason: "Make",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "just",
        argument_pattern: "*",
        reason: "Just",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "task",
        argument_pattern: "*",
        reason: "Task",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "rails",
        argument_pattern: "runner|r",
        reason: "Rails runner",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "dotnet",
        argument_pattern: "run|test",
        reason: "Dotnet run/test",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "git",
        argument_pattern: "push|pull|fetch|clone|rebase|submodule",
        reason: "Git network/dangerous subcommands",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "curl",
        argument_pattern: "*",
        reason: "Network egress",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "wget",
        argument_pattern: "*",
        reason: "Network egress",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "ssh",
        argument_pattern: "*",
        reason: "Network egress",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "scp",
        argument_pattern: "*",
        reason: "Network egress",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "sh",
        argument_pattern: "*",
        reason: "Shell",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "bash",
        argument_pattern: "*",
        reason: "Shell",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "zsh",
        argument_pattern: "*",
        reason: "Shell",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "dash",
        argument_pattern: "*",
        reason: "Shell",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "cmd",
        argument_pattern: "*",
        reason: "Shell",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "powershell",
        argument_pattern: "*",
        reason: "Shell",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "pwsh",
        argument_pattern: "*",
        reason: "Shell",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "ash",
        argument_pattern: "*",
        reason: "Shell",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "csh",
        argument_pattern: "*",
        reason: "Shell",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "tcsh",
        argument_pattern: "*",
        reason: "Shell",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "fish",
        argument_pattern: "*",
        reason: "Shell",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "ksh",
        argument_pattern: "*",
        reason: "Shell",
        check_arguments_only: false,
    },
    // Python toolchain
    RiskyCommandDefinition {
        program: "python",
        argument_pattern: "-c|-m|--command|run|exec",
        reason: "Python code execution",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "python3",
        argument_pattern: "-c|-m|--command|run|exec",
        reason: "Python code execution",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "pip3",
        argument_pattern: "install|i|ci|add|update|uninstall|download|wheel",
        reason: "Pip3 package management",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "poetry",
        argument_pattern: "run|add|install|update|publish|build|shell",
        reason: "Poetry execution/package management",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "uv",
        argument_pattern: "run|pip|tool|add|sync|publish|build",
        reason: "uv execution/package management",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "pipx",
        argument_pattern: "run|runpip|install|upgrade|inject",
        reason: "pipx package execution/installation",
        check_arguments_only: true,
    },
    // Ruby toolchain
    RiskyCommandDefinition {
        program: "ruby",
        argument_pattern: "-e|-r|run|exec",
        reason: "Ruby code execution",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "gem",
        argument_pattern: "install|i|update|uninstall",
        reason: "Gem package management",
        check_arguments_only: true,
    },
    // Privilege escalation runners
    RiskyCommandDefinition {
        program: "sudo",
        argument_pattern: "*",
        reason: "Privilege escalation",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "su",
        argument_pattern: "*",
        reason: "Privilege escalation",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "doas",
        argument_pattern: "*",
        reason: "Privilege escalation",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "runas",
        argument_pattern: "*",
        reason: "Privilege escalation",
        check_arguments_only: false,
    },
    // Container and cloud orchestration
    RiskyCommandDefinition {
        program: "docker",
        argument_pattern: "*",
        reason: "Container execution",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "podman",
        argument_pattern: "*",
        reason: "Container execution",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "kubectl",
        argument_pattern: "*",
        reason: "Kubernetes cluster management",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "terraform",
        argument_pattern: "*",
        reason: "Infrastructure provisioning",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "ansible",
        argument_pattern: "*",
        reason: "Configuration management and execution",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "ansible-playbook",
        argument_pattern: "*",
        reason: "Ansible playbook execution",
        check_arguments_only: false,
    },
    // Toolchain management
    RiskyCommandDefinition {
        program: "rustup",
        argument_pattern: "run|toolchain|update|install|default|component",
        reason: "Rust toolchain management and execution",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "gh",
        argument_pattern: "*",
        reason: "GitHub CLI network egress and API calls",
        check_arguments_only: false,
    },
    // Network transfer and socket tools
    RiskyCommandDefinition {
        program: "ftp",
        argument_pattern: "*",
        reason: "Network egress",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "sftp",
        argument_pattern: "*",
        reason: "Network egress",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "rsync",
        argument_pattern: "*",
        reason: "Network egress and file sync",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "socat",
        argument_pattern: "*",
        reason: "Network socket communication",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "nc",
        argument_pattern: "*",
        reason: "Network socket communication",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "ncat",
        argument_pattern: "*",
        reason: "Network socket communication",
        check_arguments_only: false,
    },
    // Multi-call shims and wrappers
    RiskyCommandDefinition {
        program: "busybox",
        argument_pattern: "*",
        reason: "Multi-call binary shim",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "toybox",
        argument_pattern: "*",
        reason: "Multi-call binary shim",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "env",
        argument_pattern: "*",
        reason: "Environment wrapper / command execution",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "xargs",
        argument_pattern: "*",
        reason: "Command execution wrapper",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "find",
        argument_pattern: "-exec|-execdir|-ok|-okdir",
        reason: "Find command execution",
        check_arguments_only: true,
    },
    RiskyCommandDefinition {
        program: "watch",
        argument_pattern: "*",
        reason: "Periodic command execution",
        check_arguments_only: false,
    },
    // File permission / ownership modification
    RiskyCommandDefinition {
        program: "chmod",
        argument_pattern: "*",
        reason: "File permission modification",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "chown",
        argument_pattern: "*",
        reason: "File ownership modification",
        check_arguments_only: false,
    },
    // Toolchain execution from DEFAULT_ALLOWED_COMMANDS
    RiskyCommandDefinition {
        program: "java",
        argument_pattern: "*",
        reason: "Java application execution",
        check_arguments_only: false,
    },
    RiskyCommandDefinition {
        program: "gradle",
        argument_pattern: "*",
        reason: "Gradle build execution",
        check_arguments_only: false,
    },
];
