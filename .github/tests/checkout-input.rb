# Exercise the inline guard before any private checkout or installation.
require "open3"
require "yaml"

workflow = YAML.load_file(File.expand_path("../workflows/ci.yml", __dir__))
guard, checkout = workflow.fetch("jobs").fetch("test").fetch("steps")
name = "SUBMODULE_CHECKOUT_TOKEN"
token = "${{ secrets.SUBMODULE_CHECKOUT_TOKEN }}"
abort "guard and checkout must use the same secret" unless
  guard.dig("env", name) == token && checkout.dig("with", "token") == token

# Exercise every non-NUL ASCII byte alone (NUL cannot occur in an environment
# value), and every pair and triple over ASCII whitespace plus "0" and "x".
spaces = [" ", "\t", "\n", "\v", "\f", "\r"]
alphabet = spaces + ["0", "x"]
inputs = [nil, ""]
(1..127).each { |byte| inputs << byte.chr }
(2..3).each do |length|
  alphabet.repeated_permutation(length) { |chars| inputs << chars.join }
end
padding = spaces.join * 16
inputs.concat(["synthetic-token", padding, "#{padding}0#{padding}"])

inputs.each do |input|
  # Model presence by byte values, independently of Bash's pattern substitution.
  present = input.to_s.bytes.any? { |byte| byte != 32 && !(9..13).cover?(byte) }
  env = { name => input, "LC_ALL" => "C" }
  output, errors, status = Open3.capture3(env, "/bin/bash", "-eo", "pipefail", "-c",
                                         guard.fetch("run"), unsetenv_others: true)
  context = "for #{input.inspect}, got #{status.inspect}, stdout=#{output.inspect}, stderr=#{errors.inspect}"
  if present
    abort "expected silent success #{context}" unless
      status.success? && output.empty? && errors.empty?
  else
    abort "expected one error naming #{name} #{context}" unless
      status.exitstatus == 1 && errors.empty? && output.lines.one? &&
      output.start_with?("::error::") && output.include?(name)
  end
end
puts "Checkout input guard passed all #{inputs.size} cases"
