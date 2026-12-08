Pod::Spec.new do |s|
  s.name = 'AIbertPluginOauth'
  s.version = '1.0.0'
  s.summary = 'In-memory plugin OAuth loopback receiver'
  s.description = 'Receives one phone-controlled OAuth callback without token exchange or persistence.'
  s.author = 'AIbert'
  s.license = { :type => 'Apache-2.0', :file => '../../../../../LICENSE' }
  s.homepage = 'https://github.com/llcccww12/AIbert-V2'
  s.platforms = { :ios => '16.4' }
  s.source = { git: 'https://github.com/llcccww12/AIbert-V2.git' }
  s.swift_version = '5.9'
  s.frameworks = 'Network'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.{h,m,mm,swift,hpp,cpp}'
end
