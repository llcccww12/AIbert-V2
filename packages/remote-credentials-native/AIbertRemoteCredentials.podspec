Pod::Spec.new do |s|
  s.name = 'AIbertRemoteCredentials'
  s.version = '0.1.0'
  s.summary = 'Native device identity and remote desktop credential transactions.'
  s.description = 'Native encrypted sessions, password entry and protected credential storage.'
  s.license = { :type => 'Apache-2.0', :file => '../../LICENSE' }
  s.author = 'XD Inc.'
  s.homepage = 'https://github.com/llcccww12/AIbert-V2'
  s.source = { :git => 'https://github.com/llcccww12/AIbert-V2.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.source_files = 'Sources/AIbertRemoteCredentials/**/*.swift'
  s.resource_bundles = { 'AIbertRemoteCredentialsResources' => ['Sources/AIbertRemoteCredentials/Resources/*.json'] }
  s.dependency 'JOSESwift', '= 3.0.0'
end
