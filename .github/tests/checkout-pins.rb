# Run the workflow's pin reader against offline Git trees with no submodule objects.
require "open3"
require "tmpdir"
require "yaml"

workflow = YAML.load_file(File.expand_path("../workflows/ci.yml", __dir__))
job = workflow.fetch("jobs").fetch("test")
steps = job.fetch("steps")
reader = steps.find { |step| step["id"] == "pins" }
checkouts = steps.select { |step| step["uses"]&.start_with?("actions/checkout@") }
inputs = checkouts.map { |step| step.fetch("with") }
snapshot, agent, flows, plugins = inputs
abort "unexpected checkout or persisted credentials" unless
  inputs.size == 4 && inputs.all? { |i| !i["submodules"] && i["persist-credentials"] == false }
abort "the pin reader needs an immutable superproject snapshot" unless
  snapshot["repository"] == "smithersai/monorepo" && snapshot["ref"] =~ /\A[0-9a-f]{40}\z/ &&
  snapshot["path"] == reader.fetch("working-directory")
abort "agent must use the private checkout input and recorded pin" unless
  agent["repository"] == "smithersai/agent" && agent["token"] == snapshot.fetch("token") &&
  agent["ref"] == "${{ steps.pins.outputs.agent }}" && agent["path"] == "superproject/agent"
abort "flows must use the recorded commit from the original engine" unless
  flows["repository"] == "smithersai/flows-proto" && !flows.key?("token") &&
  flows["ref"] == "${{ steps.pins.outputs.flows }}" && flows["path"] == "superproject/flows"
abort "plugins must use the triggering revision" unless
  plugins["path"] == "superproject/plugins" && (plugins.keys & %w[ref repository token]).empty?

# A valid reader tested in isolation can still run too late or be skipped in CI.
def required!(node, label)
  abort "#{label} must run unconditionally and fail the build on error" if
    node.key?("if") || node.fetch("continue-on-error", false) != false
end

required!(job, "test job")
required!(steps.first, "checkout input guard")
required!(reader, "pin reader")
checkouts.each { |step| required!(step, step.dig("with", "path")) }
abort "read pins after the snapshot and before either sibling checkout" unless
  steps.index(checkouts.first) < steps.index(reader) && steps.index(reader) < steps.index(checkouts[1])

# Match actual commands and directories, independently of step names.
required_commands = %w[agent flows plugins].map { |dir| ["npm ci", "superproject/#{dir}"] }
["npm run check", "npm run lint", "npm test"].each do |command|
  required_commands << [command, "superproject/plugins"]
end
previous = steps.index(checkouts.last)
required_commands.each do |command, dir|
  index = steps.index { |step| step["run"] == command && step["working-directory"] == dir }
  abort "missing or out of order: #{command} in #{dir}" unless index && index > previous
  required!(steps[index], "#{command} in #{dir}")
  previous = index
end

Dir.mktmpdir do |dir|
  output = File.join(dir, "output")
  env = { "HOME" => dir, "PATH" => ENV.fetch("PATH"), "GIT_CONFIG_NOSYSTEM" => "1",
          "GITHUB_OUTPUT" => output }
  options = { chdir: dir, unsetenv_others: true }
  git = lambda do |*args|
    log, status = Open3.capture2e(env, "git", *args, options)
    abort log unless status.success?
  end
  check = lambda do |invalid|
    git.call("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture")
    File.write(output, "")
    log, status = Open3.capture2e(env, "bash", "-eo", "pipefail", "-c", reader.fetch("run"), options)
    if invalid
      abort "accepted an invalid #{invalid} pin" unless
        status.exitstatus == 1 && log.include?("::error::") && log.include?(invalid)
    else
      abort "wrong sibling outputs" unless
        status.success? && File.read(output) == "agent=#{"a" * 40}\nflows=#{"b" * 40}\n"
    end
  end
  git.call("init", "-q")
  %w[agent flows ui].zip(%w[a b c]).each do |name, digit|
    git.call("update-index", "--add", "--cacheinfo", "160000", digit * 40, name)
  end
  check.call(nil)
  git.call("update-index", "--force-remove", "flows")
  check.call("flows")
  File.write(File.join(dir, "agent"), "regular file")
  git.call("add", "agent")
  check.call("agent")
end
puts "Checkout pins passed for valid, missing and non-submodule entries"
