# Exercise the workflow's pin reader on pairs of ls-tree records, including
# malformed fields that a real repository cannot produce for checkout-pins.rb.
require "open3"
require "tmpdir"
require "yaml"

workflow = YAML.load_file(File.expand_path("../workflows/ci.yml", __dir__))
steps = workflow.fetch("jobs").fetch("test").fetch("steps")
reader = steps.find { |step| step["id"] == "pins" }.fetch("run")

# Supply only the two external command results. All parsing, control flow and
# writes to GITHUB_OUTPUT come from the workflow, with no executables on PATH.
fixture = <<~'BASH'
  git() {
    [[ $# == 4 && $1 == ls-tree && $2 == HEAD && $3 == -- ]] || return 2
    case "$4" in
      agent) printf '%s\n' "$AGENT_ENTRY" ;;
      flows) printf '%s\n' "$FLOWS_ENTRY" ;;
      *) return 2 ;;
    esac
    if [[ $4 == "$FAILED_LOOKUP" ]]; then return 17; fi
  }
BASH

# Each record maps to its expected pin or nil. Alongside real tree and symlink
# shapes, isolate each invalid field so one check cannot hide another.
def records(path, other)
  sha = "0123456789abcdef" * 2 + "89abcdef"
  {
    "160000 commit #{sha}\t#{path}" => sha,
    "160000 commit #{sha.reverse}\t#{path}" => sha.reverse,
    "" => nil,
    "040000 tree #{sha}\t#{path}" => nil,
    "120000 blob #{sha}\t#{path}" => nil,
    "100644 commit #{sha}\t#{path}" => nil,
    "160000 blob #{sha}\t#{path}" => nil,
    "160000 commit #{sha.chop}\t#{path}" => nil,
    "160000 commit #{sha}0\t#{path}" => nil,
    "160000 commit #{sha.upcase}\t#{path}" => nil,
    "160000 commit #{sha.chop}g\t#{path}" => nil,
    "160000 commit #{sha}\t#{other}" => nil
  }
end

pairs = records("agent", "flows").to_a.product(records("flows", "agent").to_a)
Dir.mktmpdir do |dir|
  output = File.join(dir, "output")
  prefix = "existing=value\n"
  run = lambda do |agent_entry, flows_entry, failed_lookup = nil|
    File.write(output, prefix)
    env = { "PATH" => dir, "GITHUB_OUTPUT" => output,
            "AGENT_ENTRY" => agent_entry, "FLOWS_ENTRY" => flows_entry,
            "FAILED_LOOKUP" => failed_lookup }
    log, errors, status = Open3.capture3(env, "/bin/bash", "-eo", "pipefail", "-c",
                                        fixture + reader, chdir: dir, unsetenv_others: true)
    [log, errors, status, File.read(output)]
  end

  pairs.each do |(agent_entry, agent), (flows_entry, flows)|
    log, errors, status, result = run.call(agent_entry, flows_entry)
    context = "agent=#{agent_entry.inspect}, flows=#{flows_entry.inspect}, got #{status.inspect}, " \
              "stdout=#{log.inspect}, stderr=#{errors.inspect}, outputs=#{result.inspect}"
    if agent && flows
      abort "expected both pins for #{context}" unless
        status.success? && log.empty? && errors.empty? &&
        result == "#{prefix}agent=#{agent}\nflows=#{flows}\n"
    else
      invalid = agent ? "flows" : "agent"
      # A validated earlier pin may already have been appended before failure.
      allowed = [prefix]
      allowed << "#{prefix}agent=#{agent}\n" if agent
      abort "expected rejection of #{invalid} for #{context}" unless
        status.exitstatus == 1 && errors.empty? && log.lines.one? &&
        log.start_with?("::error::") && log.include?(invalid) && allowed.include?(result)
    end
  end

  # Even well-formed stdout is unusable if the lookup itself failed.
  (agent_entry, agent), (flows_entry, _) = pairs.first
  %w[agent flows].each do |failed|
    _, _, status, result = run.call(agent_entry, flows_entry, failed)
    allowed = [prefix]
    allowed << "#{prefix}agent=#{agent}\n" if failed == "flows"
    abort "expected #{failed} lookup failure, got #{status.inspect}, outputs=#{result.inspect}" unless
      status.exitstatus == 17 && allowed.include?(result)
  end
end
puts "Checkout pin reader passed #{pairs.size} record pairs and both lookup failures"
