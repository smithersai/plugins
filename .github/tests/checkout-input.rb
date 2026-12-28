# Exercise the inline guard before any private checkout or installation.
require "open3"
require "yaml"

workflow = YAML.load_file(File.expand_path("../workflows/ci.yml", __dir__))
guard, checkout = workflow.fetch("jobs").fetch("test").fetch("steps")
name = "SUBMODULE_CHECKOUT_TOKEN"
token = "${{ secrets.SUBMODULE_CHECKOUT_TOKEN }}"
abort "guard and checkout must use the same secret" unless
  guard.dig("env", name) == token && checkout.dig("with", "token") == token

[nil, "", " \t\n", "synthetic-token"].each do |input|
  output, status = Open3.capture2e({ name => input }, "/bin/bash", "-e", "-c",
                                  guard.fetch("run"), unsetenv_others: true)
  if input == "synthetic-token"
    abort "configured input should pass silently" unless status.success? && output.empty?
  else
    abort "missing input must fail and name the secret" unless
      status.exitstatus == 1 && output.include?("::error::") && output.include?(name)
  end
end
puts "Checkout input guard passed all four cases"
